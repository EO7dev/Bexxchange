import React from 'react';
import { AlertCircle, RotateCcw } from 'lucide-react';
import { Button } from '../../components/ui/button';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected application error occurred.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('bexxchange ErrorBoundary caught error:', error);
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-background flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-card border border-border rounded-xl p-8 space-y-4">
            <div className="flex items-center gap-3 text-destructive">
              <AlertCircle className="h-5 w-5 shrink-0" />
              <h2 className="text-lg font-semibold text-foreground">
                Unable to complete operation
              </h2>
            </div>
            <p className="text-sm text-muted-foreground leading-relaxed">
              A security rule check or network failure interrupted this action. Review the details below or return to the marketplace.
            </p>
            <div className="bg-muted rounded-md p-3 font-mono text-xs text-foreground break-words max-h-40 overflow-auto">
              {this.state.errorMessage}
            </div>
            <div className="flex items-center gap-3 pt-2">
              <Button onClick={this.handleReset} variant="default" className="gap-2">
                <RotateCcw className="h-4 w-4" />
                Return to Marketplace
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
