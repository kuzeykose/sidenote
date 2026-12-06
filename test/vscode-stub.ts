/** Minimal `vscode` stand-in so Vitest can import modules that touch the API. */

export class Uri {
  constructor(public readonly fsPath: string) {}

  static parse(value: string): Uri {
    return new Uri(value);
  }

  static file(path: string): Uri {
    return new Uri(path);
  }

  static joinPath(base: Uri, ...parts: string[]): Uri {
    return new Uri([base.fsPath, ...parts].join('/'));
  }

  toString(): string {
    return this.fsPath;
  }
}

export class Position {
  constructor(
    public line: number,
    public character: number,
  ) {}

  translate(lineDelta: number, characterDelta = 0): Position {
    return new Position(this.line + lineDelta, this.character + characterDelta);
  }
}

export class Range {
  readonly start: Position;
  readonly end: Position;

  constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
    if (typeof a === 'number' && typeof b === 'number') {
      this.start = new Position(a, b);
      this.end = new Position(c ?? a, d ?? b);
    } else {
      this.start = a as Position;
      this.end = b as Position;
    }
  }
}

export class MarkdownString {
  value: string;
  isTrusted: boolean | { enabledCommands: readonly string[] } = false;
  supportThemeIcons: boolean;

  constructor(value = '', supportThemeIcons = false) {
    this.value = value;
    this.supportThemeIcons = supportThemeIcons;
  }

  appendMarkdown(text: string): MarkdownString {
    this.value += text;
    return this;
  }
}

export class InlayHint {
  paddingLeft?: boolean;
  tooltip?: string;
  constructor(
    public position: Position,
    public label: string,
    public kind?: number,
  ) {}
}

export enum InlayHintKind {
  Type = 1,
  Parameter = 2,
}

export enum DecorationRangeBehavior {
  OpenOpen = 0,
  ClosedClosed = 1,
  OpenClosed = 2,
  ClosedOpen = 3,
}

export enum ProgressLocation {
  SourceControl = 1,
  Window = 10,
  Notification = 15,
}

export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}

export class CancellationTokenSource {
  private listeners: Array<() => unknown> = [];
  readonly token: {
    isCancellationRequested: boolean;
    onCancellationRequested: (listener: () => unknown) => { dispose(): void };
  };

  constructor() {
    this.token = {
      isCancellationRequested: false,
      onCancellationRequested: (listener: () => unknown) => {
        this.listeners.push(listener);
        return { dispose() {} };
      },
    };
  }

  cancel(): void {
    if (this.token.isCancellationRequested) {
      return;
    }
    this.token.isCancellationRequested = true;
    for (const listener of this.listeners) {
      listener();
    }
  }

  dispose(): void {
    this.listeners = [];
  }
}

const disposable = () => ({ dispose() {} });

export const window = {
  createTextEditorDecorationType: () => ({ dispose() {}, key: 'stub' }),
  createOutputChannel: () => ({
    appendLine() {},
    show() {},
    dispose() {},
  }),
  createStatusBarItem: () => ({
    name: '',
    text: '',
    tooltip: '',
    command: undefined as string | undefined,
    show() {},
    hide() {},
    dispose() {},
  }),
  showInformationMessage: async () => undefined,
  showWarningMessage: async () => undefined,
  showQuickPick: async () => undefined,
  showInputBox: async () => undefined,
  showTextDocument: async () => undefined,
  withProgress: async (
    _options: unknown,
    task: (
      progress: { report(value: unknown): void },
      token: { isCancellationRequested: boolean; onCancellationRequested: () => { dispose(): void } },
    ) => unknown,
  ) =>
    task(
      { report() {} },
      {
        isCancellationRequested: false,
        onCancellationRequested: (_listener?: () => unknown) => disposable(),
      },
    ),
  visibleTextEditors: [] as unknown[],
  activeTextEditor: undefined as unknown,
  onDidChangeTextEditorSelection: () => disposable(),
  onDidChangeTextEditorVisibleRanges: () => disposable(),
  onDidChangeActiveTextEditor: () => disposable(),
  onDidChangeVisibleTextEditors: () => disposable(),
};

export class Disposable {
  constructor(private readonly callOnDispose?: () => void) {}

  dispose(): void {
    this.callOnDispose?.();
  }

  static from(...disposables: Array<{ dispose(): void }>): Disposable {
    return new Disposable(() => {
      for (const item of disposables) {
        item.dispose();
      }
    });
  }
}

export const workspace = {
  getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }),
  openTextDocument: async () => ({
    getText: () => '',
    lineCount: 0,
    lineAt: () => ({ text: '', range: new Range(0, 0, 0, 0) }),
    uri: new Uri('untitled:stub'),
  }),
  workspaceFolders: [] as { uri: Uri }[],
  onDidChangeTextDocument: () => disposable(),
  onDidChangeConfiguration: () => disposable(),
  onDidCloseTextDocument: () => disposable(),
};

export const languages = {
  registerInlayHintsProvider: () => ({ dispose() {} }),
};

export const commands = {
  registerCommand: () => ({ dispose() {} }),
  executeCommand: async () => undefined,
};

let clipboardText = '';

export const env = {
  clipboard: {
    writeText: async (text: string) => {
      clipboardText = text;
    },
    readText: async () => clipboardText,
  },
};
