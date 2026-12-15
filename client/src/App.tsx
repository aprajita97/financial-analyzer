import { TooltipProvider } from '@databricks/appkit-ui/react';
import { AnalyzerPage } from './pages/AnalyzerPage';
import { APP_TITLE } from './pivot/fields';

export default function App() {
  return (
    <TooltipProvider>
      <div className="flex min-h-screen flex-col bg-background">
        <header className="flex items-center gap-4 border-b px-4 py-3 md:px-6">
          <div>
            <h1 className="text-lg font-semibold leading-tight text-foreground">{APP_TITLE}</h1>
            <p className="text-xs text-muted-foreground">Drag-and-drop pivot over governed financial actuals · read-only</p>
          </div>
        </header>
        <main className="flex-1 p-4 md:p-6">
          <AnalyzerPage />
        </main>
      </div>
    </TooltipProvider>
  );
}
