package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

// The CLI writes the current managed AW listener, never a token or a LAN URL.
func destination(value string) (string, error) {
	addr, err := netip.ParseAddrPort(strings.TrimSpace(value))
	if err != nil || !addr.Addr().IsLoopback() || addr.Addr().Zone() != "" || addr.Port() == 0 {
		return "", errors.New("invalid Workbench loopback address")
	}
	return "http://" + addr.String(), nil
}

type lookup func(context.Context, string) (*apitype.WhoIsResponse, error)

func gate(host string, owner tailcfg.UserID, who lookup, target string) http.Handler {
	u, err := url.Parse(target)
	if err != nil {
		panic(err)
	}
	rp := &httputil.ReverseProxy{
		Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(u)
			p.Out.Host = host
		},
		Transport: &http.Transport{IdleConnTimeout: 60 * time.Second, ResponseHeaderTimeout: 120 * time.Second},
		ErrorLog:  log.New(io.Discard, "", 0),
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.EqualFold(strings.TrimSuffix(r.Host, ":443"), host) || r.Method == http.MethodConnect {
			http.Error(w, "Invalid destination", 421)
			return
		}
		peer, err := who(r.Context(), r.RemoteAddr)
		if err != nil || owner == 0 || peer == nil || peer.Node == nil || peer.Node.User != owner || peer.Node.IsTagged() || peer.UserProfile == nil || peer.UserProfile.ID != owner {
			http.Error(w, "Access denied", 403)
			return
		}
		rp.ServeHTTP(w, r)
	})
}

func save(name, value string) {
	if value == "" {
		_ = os.Remove(name)
		return
	}
	value += "\n"
	if data, err := os.ReadFile(name); err == nil && string(data) == value {
		return
	}
	f, err := os.CreateTemp(".", ".mobile-*")
	if err != nil {
		return
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(value)
	if f.Close() == nil && err == nil {
		_ = os.Rename(f.Name(), name)
	}
}

var loginLink = regexp.MustCompile(`^https://login\.tailscale\.com/a/[a-zA-Z0-9_-]+$`)

// A standalone login can authorize the node without a target or a listener.
func loginStep(out io.Writer, state, link, previous string) (string, bool) {
	if state == "Running" {
		return "", true
	}
	if state == "NeedsMachineAuth" && previous != state {
		fmt.Fprintln(out, "Approve aw-mobile in the Tailscale admin console.")
		return state, false
	}
	if state == "NeedsLogin" && link != previous && loginLink.MatchString(link) {
		fmt.Fprintln(out, "Authorize aw-mobile in your browser. Keep this sign-in link private.\n"+link)
		return link, false
	}
	return previous, false
}

func run(ctx context.Context, loginOnly bool) error {
	root, err := os.Getwd()
	if err != nil {
		return err
	}
	var dest, previous string
	if !loginOnly {
		save("login.url", "")
		save("url", "")
		data, err := os.ReadFile("target")
		if err != nil {
			return err
		}
		dest, err = destination(string(data))
		if err != nil {
			return err
		}
		save("status", "Connecting to Tailscale")
		defer save("login.url", "")
		defer save("url", "")
	}
	s := &tsnet.Server{Dir: filepath.Join(root, "node"), Hostname: "aw-mobile", UserLogf: func(string, ...any) {}}
	lc, err := s.LocalClient()
	if err != nil {
		if !loginOnly {
			save("status", "Cannot start Tailscale")
		}
		return err
	}
	defer s.Close()
	for {
		st, err := lc.StatusWithoutPeers(ctx)
		if err != nil {
			return err
		}
		delay := 2 * time.Second
		switch {
		case loginOnly:
			var done bool
			previous, done = loginStep(os.Stdout, st.BackendState, st.AuthURL, previous)
			if done {
				return nil
			}
		case st.BackendState != "Running":
			save("status", st.BackendState)
			if strings.HasPrefix(st.AuthURL, "https://login.tailscale.com/") {
				save("login.url", st.AuthURL)
			} else {
				save("login.url", "")
			}
		case st.Self == nil || st.CurrentTailnet == nil || st.Self.UserID == 0:
			save("login.url", "")
			save("status", "Waiting for device identity")
		default:
			save("login.url", "")
			name := strings.TrimSuffix(st.Self.DNSName, ".")
			if !st.CurrentTailnet.MagicDNSEnabled || !slices.Contains(st.CertDomains, name) {
				save("status", "Enable MagicDNS and HTTPS certificates at https://login.tailscale.com/admin/dns")
				delay = 10 * time.Second
				break
			}
			listener, err := s.ListenTLS("tcp", ":443")
			if err != nil {
				save("status", "Waiting for private HTTPS")
				return err
			}
			defer listener.Close()
			server := &http.Server{Handler: gate(name, st.Self.UserID, lc.WhoIs, dest), ReadHeaderTimeout: 15 * time.Second, IdleTimeout: 90 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
			go func() { <-ctx.Done(); server.Close() }()
			address := "https://" + name + "/mobile/"
			save("last-url", address)
			save("url", address)
			save("status", "Private HTTPS listener running")
			err = server.Serve(listener)
			if errors.Is(err, http.ErrServerClosed) {
				return nil
			}
			return err
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(delay):
		}
	}
}

func main() {
	syscall.Umask(0o077)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if len(os.Args) > 1 {
		if len(os.Args) != 2 || os.Args[1] != "--login-only" || run(ctx, true) != nil || ctx.Err() != nil {
			os.Exit(1)
		}
		return
	}
	if err := run(ctx, false); err != nil && ctx.Err() == nil {
		log.Print("Private gateway unavailable. Retrying.")
		os.Exit(1)
	}
	save("status", "Stopped")
}
