import * as path from 'node:path';
import * as vscode from 'vscode';
import type { LocalFiles } from '../../core/acp/localAccess.js';
import type { WorkspaceRoot } from './localAccess.js';

async function exists(uri: vscode.Uri): Promise<boolean> {
  try { await vscode.workspace.fs.stat(uri); return true; } catch { return false; }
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

/** The open document wins over disk, so the agent reads unsaved edits. */
function openDocument(uri: vscode.Uri): vscode.TextDocument | undefined {
  return vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
}

export function workspaceFiles(roots: WorkspaceRoot[]): LocalFiles {
  return {
    async read(absolutePath) {
      const uri = toUri(roots, absolutePath);
      const open = openDocument(uri);
      if (open) return open.getText();
      return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    },

    readBytes(absolutePath) {
      return Promise.resolve(vscode.workspace.fs.readFile(toUri(roots, absolutePath)));
    },

    async write(absolutePath, content) {
      const uri = toUri(roots, absolutePath);
      const edit = new vscode.WorkspaceEdit();
      if (await exists(uri)) {
        const doc = await vscode.workspace.openTextDocument(uri);
        edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), content);
      } else {
        edit.createFile(uri, { ignoreIfExists: true });
        edit.insert(uri, new vscode.Position(0, 0), content);
      }
      if (!await vscode.workspace.applyEdit(edit)) {
        throw new Error(`could not apply the edit to ${absolutePath}`);
      }
      await (await vscode.workspace.openTextDocument(uri)).save();
    },
  };
}
