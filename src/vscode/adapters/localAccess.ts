import * as path from 'node:path';
import * as vscode from 'vscode';

export type EditorAccessMode = 'off' | 'read' | 'full';

export interface WorkspaceRoot {
  path: string;
  uri: vscode.Uri;
}

export function editorAccessMode(): EditorAccessMode {
  const v = vscode.workspace.getConfiguration('patapscoRemote').get<string>('chat.editorAccess', 'full');
  return v === 'off' || v === 'read' ? v : 'full';
}

export function workspaceRoots(): WorkspaceRoot[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => ({
    path: f.uri.scheme === 'file' ? f.uri.fsPath : f.uri.path,
    uri: f.uri,
  }));
}

export function localRoots(): string[] {
  return workspaceRoots().map((r) => r.path);
}

/**
 * A remote window's folders are `vscode-remote:`, and `workspace.fs` proxies
 * those to the pod. Rebuilding the path as `file:` would read this machine.
 */
export function toUri(roots: WorkspaceRoot[], absolutePath: string): vscode.Uri {
  for (const root of roots) {
    if (absolutePath === root.path) return root.uri;
    if (!absolutePath.startsWith(root.path.endsWith(path.sep) ? root.path : root.path + path.sep)) continue;
    return vscode.Uri.joinPath(root.uri, path.relative(root.path, absolutePath).split(path.sep).join('/'));
  }
  return vscode.Uri.file(absolutePath);
}
