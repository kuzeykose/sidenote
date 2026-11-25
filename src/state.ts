export type BlockStatus = 'loading' | 'fresh' | 'stale';

export function getFileState(_uri: string): Map<string, BlockStatus> {
  return new Map();
}
