import React from "react";

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  onReload?: () => void;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  override componentDidCatch(error: Error, _info: React.ErrorInfo): void {
    console.error(`Mad Fleet View UI error (${error.name || "Error"}).`);
  }

  private readonly handleReset = (): void => {
    this.props.onReset?.();
    this.setState({ error: null });
  };

  private readonly handleReload = (): void => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    window.location.reload();
  };

  override render(): React.ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    return (
      <main className="error-boundary-shell">
        <section
          aria-labelledby="error-boundary-title"
          className="error-boundary-card"
          role="alert"
        >
          <h1 id="error-boundary-title">Something went wrong</h1>
          <p className="error-boundary-description">
            Mad Fleet View encountered an unexpected rendering error. You can try recovering the
            current view or reload the page.
          </p>
          <div className="error-boundary-actions">
            <button onClick={this.handleReset} type="button">
              Try again
            </button>
            <button className="secondary" onClick={this.handleReload} type="button">
              Reload page
            </button>
          </div>
        </section>
      </main>
    );
  }
}
