import { binaryName, type Manifest } from './binary.js';

export interface Missing {
  key: string;
  where: string;
  manifest?: Manifest;
  remoteCache?: string;
  problems: string[];
}

export function installInstructions(m: Missing): string {
  const [os, arch] = m.key.split('-');
  const ociArch = arch === 'x64' ? 'amd64' : arch;
  const ociOs = os === 'win32' ? 'windows' : os;
  const file = binaryName(os);
  const tag = m.manifest?.tag ?? m.manifest?.version ?? '<tag>';
  const ref = m.manifest?.registry && m.manifest.repository ? `${m.manifest.registry}/${m.manifest.repository}:${tag}` : `<registry>/<repository>:${tag}`;
  const lines = [
    `# zip-ties-client for ${m.key} (${m.where})`,
    '',
    `Patapsco Remote runs zip-ties-client ${tag} on ${m.where}, and could not get the \`${m.key}\` build there.`,
    '',
    '## Fetch it on a machine that can reach the registry',
    '',
    '```sh',
    `oras pull --platform ${ociOs}/${ociArch} ${ref} -o zip-ties-client-${m.key}`,
    `tar -xzf zip-ties-client-${m.key}/zip-ties-client-${ociOs}-${ociArch}.tar.gz -C zip-ties-client-${m.key}`,
    '```',
    '',
    `Or, from a patapsco-remote checkout: \`just bins oci <folder> ${tag} ${m.manifest?.channel ?? 'dev'}\` lays out every platform.`,
    '',
    '## Put it where the extension looks',
    '',
  ];
  if (m.remoteCache) {
    lines.push(`- On ${m.where}: \`${m.remoteCache}\` (create the folders; make it executable).`);
  }
  lines.push(
    `- On this computer: a folder set as \`patapscoRemote.backend.directory\`, laid out \`${m.key}/${file}\`; the extension copies it${m.remoteCache ? ` to ${m.where}` : ''} from there.`,
    '- Or install the platform VSIX that carries it' + (m.remoteCache ? ` in ${m.where} (\`code --install-extension remote-${m.key}.vsix\` there).` : '.'),
    '',
    'Then run **Patapsco Remote: Start zip-ties-client Again**.',
  );
  if (m.problems.length) lines.push('', '## What was tried', '', ...m.problems.map((p) => `- ${p}`));
  return lines.join('\n') + '\n';
}
