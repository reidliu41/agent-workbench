package main

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/tailcfg"
)

const host = "aw-mobile.test.invalid"

func TestLoginStep(t *testing.T) {
	var out strings.Builder
	const link = "https://login.tailscale.com/a/testOnly"
	last, done := loginStep(&out, "NeedsLogin", link+"?unexpected", "")
	if done || last != "" || out.Len() != 0 {
		t.Fatal("unexpected login address accepted")
	}
	last, done = loginStep(&out, "NeedsLogin", link, last)
	if done || last != link {
		t.Fatal("did not request authorization")
	}
	last, _ = loginStep(&out, "NeedsLogin", link, last)
	last, _ = loginStep(&out, "NeedsMachineAuth", "", last)
	_, done = loginStep(&out, "Running", "", last)
	if !done || strings.Count(out.String(), link) != 1 || !strings.Contains(out.String(), "Approve") {
		t.Fatal("login did not complete cleanly")
	}
}

func TestDestination(t *testing.T) {
	for _, input := range []string{"127.0.0.1:3030", "[::1]:43123"} {
		if got, err := destination(input + "\n"); err != nil || got != "http://"+input {
			t.Fatal(input, got, err)
		}
	}
	for _, input := range []string{"", "0.0.0.0:3030", "example.org:443", "192.0.2.1:22", "127.0.0.1:0", "127.0.0.1:80/other"} {
		if _, err := destination(input); err == nil {
			t.Fatal("unexpected destination", input)
		}
	}
}

func localAW(t *testing.T) string {
	t.Helper()
	dest, err := destination(os.Getenv("TEST_AW"))
	if err != nil {
		t.Fatal(err)
	}
	return dest
}

func peer(_ context.Context, addr string) (*apitype.WhoIsResponse, error) {
	if addr == "" {
		return nil, errors.New("no identity")
	}
	return &apitype.WhoIsResponse{Node: &tailcfg.Node{User: 1}, UserProfile: &tailcfg.UserProfile{ID: 1}}, nil
}
func TestPrivateBoundary(t *testing.T) {
	for _, test := range []struct {
		name  string
		owner tailcfg.UserID
		host  string
		code  int
	}{
		{"another user", 2, host, 403}, {"unknown user", 0, host, 403}, {"incorrect hostname", 1, "other.test.invalid", 421}, {"lookup error", 1, host, 403}, {"tagged", 1, host, 403},
	} {
		t.Run(test.name, func(t *testing.T) {
			fn := func(ctx context.Context, a string) (*apitype.WhoIsResponse, error) {
				if test.name == "lookup error" {
					return peer(ctx, "")
				}
				p, err := peer(ctx, a)
				if test.name == "tagged" {
					p.Node.Tags = []string{"tag:server"}
				}
				return p, err
			}
			req := httptest.NewRequest("GET", "https://"+test.host+"/mobile/", nil)
			req.Header.Set("X-Forwarded-For", "100.88.0.17")
			rec := httptest.NewRecorder()
			gate(host, test.owner, fn, "http://127.0.0.1:1").ServeHTTP(rec, req)
			if rec.Code != test.code {
				t.Fatal(rec.Code)
			}
		})
	}
}

func TestWebsocketTunnel(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host || r.Header.Get("Origin") != "https://"+host || r.URL.RequestURI() != "/ws?q=abc%20xyz" || r.Header.Get("X-Forwarded-For") != "" {
			http.Error(w, "bad request", 400)
			return
		}
		c, rw, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer c.Close()
		c.SetDeadline(time.Now().Add(5 * time.Second))
		rw.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
		rw.Flush()
		buf := make([]byte, 4)
		if _, err := io.ReadFull(rw, buf); err != nil || string(buf) != "ping" {
			t.Error("client to server failed")
			return
		}
		c.Write([]byte("pong"))
	}))
	defer backend.Close()
	outer := httptest.NewTLSServer(gate(host, 1, peer, backend.URL))
	defer outer.Close()
	client := outer.Client()
	ctx, cancel := context.WithTimeout(context.Background(), 7*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", outer.URL+"/ws?q=abc%20xyz", nil)
	req.Host = host
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Origin", "https://"+host)
	req.Header.Set("X-Forwarded-For", "127.0.0.1")
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 101 {
		t.Fatal(resp.StatusCode)
	}
	w := resp.Body.(io.ReadWriter)
	if _, err := w.Write([]byte("ping")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 4)
	if _, err := io.ReadFull(bufio.NewReader(w), buf); err != nil || string(buf) != "pong" {
		t.Fatal("server to client failed", err)
	}
}

func TestAWMobile(t *testing.T) {
	if os.Getenv("TEST_AW") == "" {
		t.Skip("requires running workbench")
	}
	outer := httptest.NewTLSServer(gate(host, 1, peer, localAW(t)))
	defer outer.Close()
	for _, test := range []struct {
		url  string
		code int
	}{{"/mobile/", 200}, {"/mobile/app.webmanifest", 200}, {"/mobile/sw.js", 200}, {"/api/health", 200}, {"/api/backends", 401}} {
		client := outer.Client()
		client.Timeout = 5 * time.Second
		req, _ := http.NewRequest("GET", outer.URL+test.url, nil)
		req.Host = host
		req.Header.Set("Origin", "https://"+host)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != test.code || err != nil {
			t.Errorf("%s %d %v", test.url, resp.StatusCode, err)
		}
		if test.url == "/mobile/" && !strings.Contains(string(body), "Agent Workbench") {
			t.Error("no AW app")
		}
		t.Logf("%s HTTP %d", test.url, resp.StatusCode)
	}
}

func TestRealAWWebsocketRejectsUnauthenticated(t *testing.T) {
	if os.Getenv("TEST_AW") == "" {
		t.Skip("requires running workbench")
	}
	outer := httptest.NewTLSServer(gate(host, 1, peer, localAW(t)))
	defer outer.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	r, _ := http.NewRequestWithContext(ctx, "GET", outer.URL+"/ws?mobile=1", nil)
	r.Host = host
	r.Header.Set("Connection", "Upgrade")
	r.Header.Set("Upgrade", "websocket")
	r.Header.Set("Sec-WebSocket-Version", "13")
	r.Header.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
	r.Header.Set("Origin", "https://"+host)
	resp, err := outer.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 101 {
		t.Fatal(resp.StatusCode)
	}
	var header [4]byte
	if _, err := io.ReadFull(resp.Body, header[:]); err != nil {
		t.Fatal(err)
	}
	code := int(header[2])*256 + int(header[3])
	if header[0] != 0x88 || code != 1008 {
		t.Fatal("expected policy close", code)
	}
	t.Log("AW mobile WebSocket upgraded, refused missing token with close code 1008")
}
