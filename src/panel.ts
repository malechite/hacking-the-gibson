import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import type { ToWebview } from './events.ts';

/** The editor tab that hosts the scene. Messages posted before the page is ready are held and sent once it is. */
export class GibsonPanel {
  private panel: vscode.WebviewPanel;
  private ready = false;
  private pending: ToWebview[] = [];
  private disposed = false;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly onReady: () => void,
    private readonly onDispose: () => void,
  ) {
    this.panel = vscode.window.createWebviewPanel(
      'hackingTheGibson',
      'The Gibson',
      { viewColumn: vscode.ViewColumn.One, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist'), vscode.Uri.joinPath(extensionUri, 'media')],
      },
    );
    this.panel.webview.html = this.html();
    this.panel.webview.onDidReceiveMessage((m) => {
      if (m?.type === 'ready') {
        // Held events first, in the order they happened; then the caller sends current state.
        this.ready = true;
        for (const p of this.pending) this.panel.webview.postMessage(p);
        this.pending = [];
        this.onReady();
      }
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      this.onDispose();
    });
  }

  post(msg: ToWebview): void {
    if (this.disposed) return;
    if (this.ready) this.panel.webview.postMessage(msg);
    else if (this.pending.length < 500) this.pending.push(msg);
  }

  reveal(): void {
    this.panel.reveal(vscode.ViewColumn.One, true);
  }

  dispose(): void {
    this.panel.dispose();
  }

  private html(): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const src = this.panel.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'));
    const csp = [
      `default-src 'none'`,
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      `img-src data: blob:`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>The Gibson</title>
<style nonce="${nonce}">html,body{margin:0;height:100%;overflow:hidden;background:#000}canvas{display:block}</style>
</head>
<body>
<script nonce="${nonce}" src="${src}"></script>
</body>
</html>`;
  }
}
