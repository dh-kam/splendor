import { Component } from 'react';

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message || '예기치 않은 화면 오류가 발생했습니다.',
    };
  }

  componentDidCatch(error, info) {
    console.error('Splendor ErrorBoundary caught error:', error, info);
  }

  handleRecover = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <main className="error-boundary-shell" role="alert">
          <div className="steam-modal-card error-boundary-card">
            <h1 className="modal-title">화면을 복구해야 합니다</h1>
            <p className="error-boundary-desc">
              일시적인 데이터 또는 렌더링 오류로 화면 표시가 중단되었습니다.
            </p>
            {this.state.errorMessage && (
              <code className="error-boundary-code">{this.state.errorMessage}</code>
            )}
            <div className="error-boundary-actions">
              <button type="button" className="btn-gilded-primary" onClick={this.handleRecover}>
                다시 시도
              </button>
              <button
                type="button"
                className="btn-gilded-secondary"
                onClick={() => window.location.reload()}
              >
                새로고침
              </button>
            </div>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
