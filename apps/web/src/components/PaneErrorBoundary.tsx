import React from 'react';

interface PaneErrorBoundaryProps {
  paneName: string;
  children: React.ReactNode;
}

interface PaneErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class PaneErrorBoundary extends React.Component<
  PaneErrorBoundaryProps,
  PaneErrorBoundaryState
> {
  constructor(props: PaneErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): PaneErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown): void {
    console.error(`[TTTRPGE ${this.props.paneName}] render error:`, error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <section className="pane" aria-label={`${this.props.paneName} 渲染异常`}>
          <header className="pane-header">
            <h2 className="pane-title">{this.props.paneName}</h2>
          </header>
          <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ color: 'var(--hazard)', fontWeight: 600 }}>
              面板渲染异常（其余面板不受影响）
            </div>
            <pre
              style={{
                margin: 0,
                padding: 10,
                borderRadius: 6,
                background: 'rgba(0,0,0,0.35)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
                fontSize: 12,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {this.state.errorMessage}
            </pre>
            <div>
              <button
                type="button"
                className="btn-primary"
                onClick={() => this.setState({ hasError: false, errorMessage: '' })}
              >
                重试渲染
              </button>
            </div>
          </div>
        </section>
      );
    }

    return this.props.children;
  }
}
