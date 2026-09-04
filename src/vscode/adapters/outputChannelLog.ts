import * as vscode from 'vscode';
import { setLogSink } from '../../log.js';

export function initLog(): vscode.OutputChannel {
  const channel = vscode.window.createOutputChannel('Patapsco Remote');
  setLogSink(channel);
  return channel;
}
