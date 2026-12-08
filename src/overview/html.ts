/**
 * Static HTML for the Overview sidebar view. Like the settings page it holds
 * no user data: the page asks for state with `{type:'ready'}` and draws from
 * the `state` message with textContent only. The only values interpolated are
 * the CSP source and a per-load nonce.
 */
export function renderOverviewHtml(input: { cspSource: string; nonce: string }): string {
  const { cspSource, nonce } = input;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Sidenote</title>
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 4px 12px 20px; }
  h2 { font-size: 0.85em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); margin: 18px 0 6px; }
  .muted { color: var(--vscode-descriptionForeground); }
  .status { padding: 8px 10px; border-left: 3px solid var(--vscode-charts-green, #3fb950); background: var(--vscode-textBlockQuote-background); }
  .status.warn { border-left-color: var(--vscode-editorWarning-foreground, #cca700); }
  .status ul { margin: 4px 0 0; padding-left: 16px; }
  .status .title { font-weight: 600; }
  .error { margin-top: 8px; padding: 8px 10px; border-left: 3px solid var(--vscode-errorForeground); background: var(--vscode-inputValidation-errorBackground, transparent); word-break: break-word; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; }
  button { padding: 4px 12px; border: none; border-radius: 2px; font: inherit; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button:disabled { opacity: 0.6; cursor: default; }
  button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.wide { width: 100%; }
  .file-name { font-weight: 600; word-break: break-all; }
  .counts { margin-top: 2px; }
  ul.blocks { list-style: none; margin: 8px 0 0; padding: 0; }
  ul.blocks li { padding: 4px 6px; border-radius: 3px; cursor: pointer; }
  ul.blocks li:hover, ul.blocks li:focus { background: var(--vscode-list-hoverBackground); outline: none; }
  ul.blocks li:focus-visible { outline: 1px solid var(--vscode-focusBorder); }
  .head { display: flex; gap: 6px; align-items: baseline; }
  .name { font-family: var(--vscode-editor-font-family); font-size: 0.95em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .line { margin-left: auto; flex: none; font-size: 0.85em; }
  .dot { flex: none; width: 7px; height: 7px; border-radius: 50%; transform: translateY(-1px); background: var(--vscode-descriptionForeground); opacity: 0.5; }
  .dot.explained { background: var(--vscode-charts-green, #3fb950); opacity: 1; }
  .dot.outdated { background: var(--vscode-editorWarning-foreground, #cca700); opacity: 1; }
  .dot.explaining { background: var(--vscode-progressBar-background, #0e70c0); opacity: 1; }
  .label { margin: 2px 0 0 13px; font-size: 0.92em; }
  .label.none { font-style: italic; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<div id="status" class="status" role="status"></div>
<div class="row"><button id="settings" class="secondary">Settings</button></div>

<h2>Current file</h2>
<p id="no-file" class="muted">Open a file to see its sidenotes.</p>
<section id="file" hidden>
  <div id="file-name" class="file-name"></div>
  <div id="counts" class="counts muted"></div>
  <div class="row"><button id="explain" class="wide">Add sidenotes to this file</button></div>
  <p id="file-note" class="muted" hidden></p>
  <ul id="blocks" class="blocks" aria-label="Blocks in this file"></ul>
</section>
<div id="last-error" class="error" role="alert" hidden></div>

<h2>Workspace</h2>
<div id="cache" class="muted"></div>
<div class="row">
  <button id="clear-cache" class="secondary">Clear cache</button>
  <button id="show-log" class="secondary">Show log</button>
</div>

<script nonce="${nonce}">
(function () {
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const send = (message) => vscode.postMessage(message);

  $('settings').addEventListener('click', () => send({ type: 'openSettings' }));
  $('explain').addEventListener('click', () => send({ type: 'explainFile' }));
  $('clear-cache').addEventListener('click', () => send({ type: 'clearCache' }));
  $('show-log').addEventListener('click', () => send({ type: 'showLog' }));

  function renderStatus(state) {
    const box = $('status');
    box.textContent = '';
    const title = document.createElement('div');
    title.className = 'title';
    if (state.ready) {
      box.classList.remove('warn');
      title.textContent = 'Ready';
      const detail = document.createElement('div');
      detail.className = 'muted';
      detail.textContent = state.providerLine;
      box.append(title, detail);
      return;
    }
    box.classList.add('warn');
    title.textContent = 'Not ready to explain';
    const list = document.createElement('ul');
    for (const warning of state.warnings) {
      const item = document.createElement('li');
      item.textContent = warning;
      list.appendChild(item);
    }
    box.append(title, list);
  }

  const STATE_TEXT = {
    explained: 'Explained',
    outdated: 'Code changed since it was explained',
    explaining: 'Explaining…',
    'not-explained': 'Not explained yet',
  };

  function renderBlocks(blocks) {
    const host = $('blocks');
    host.textContent = '';
    for (const block of blocks) {
      const item = document.createElement('li');
      item.tabIndex = 0;
      item.style.paddingLeft = (6 + Math.min(block.depth, 6) * 12) + 'px';
      item.title = block.kind + ' ' + block.name + ' — ' + STATE_TEXT[block.state];

      const head = document.createElement('div');
      head.className = 'head';
      const dot = document.createElement('span');
      dot.className = 'dot ' + block.state;
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = block.name;
      const line = document.createElement('span');
      line.className = 'line muted';
      line.textContent = 'L' + block.line;
      head.append(dot, name, line);

      const label = document.createElement('div');
      label.className = 'label muted' + (block.label ? '' : ' none');
      label.textContent = block.label ?? STATE_TEXT[block.state];

      item.append(head, label);
      const reveal = () => send({ type: 'reveal', line: block.line });
      item.addEventListener('click', reveal);
      item.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          reveal();
        }
      });
      host.appendChild(item);
    }
  }

  function renderFile(state) {
    const file = state.file;
    $('no-file').hidden = file !== undefined;
    $('file').hidden = file === undefined;
    if (!file) {
      return;
    }
    $('file-name').textContent = file.name;
    const parts = [];
    if (file.total === 0) {
      parts.push('No explainable blocks');
    } else {
      parts.push(file.explained + ' of ' + file.total + ' blocks explained');
      if (file.outdated > 0) {
        parts.push(file.outdated + ' outdated');
      }
    }
    $('counts').textContent = parts.join(' · ');

    const button = $('explain');
    const busy = state.explaining !== undefined;
    button.disabled = busy || !state.ready || file.total === 0;
    button.textContent = busy ? 'Adding sidenotes to ' + state.explaining + '…' : 'Add sidenotes to this file';

    $('file-note').hidden = !state.fileNote;
    $('file-note').textContent = state.fileNote ?? '';
    renderBlocks(file.blocks);
  }

  function render(state) {
    renderStatus(state);
    renderFile(state);
    const error = $('last-error');
    error.hidden = !state.lastError;
    error.textContent = state.lastError ? 'Last Explain failed: ' + state.lastError : '';
    $('cache').textContent = state.cachedCount === 1
      ? '1 cached description'
      : state.cachedCount + ' cached descriptions';
    $('clear-cache').disabled = state.cachedCount === 0;
  }

  window.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'state') {
      render(event.data.state);
    }
  });
  send({ type: 'ready' });
})();
</script>
</body>
</html>`;
}
