import * as vscode from 'vscode';
import { isRunningRemotely } from '../proposedApi.js';
/** A forward's `http://127.0.0.1:<port>/` as this computer reaches it: in a remote window VS Code forwards the
 *  remote's port (it shows in the Ports view) and answers the address to open. */
export async function reachable(url: string): Promise<vscode.Uri> {
  const uri = vscode.Uri.parse(url);
  return isRunningRemotely() ? vscode.env.asExternalUri(uri) : uri;
}
