// The shared `src/` modules use VS Code's global `Thenable` type in a few signatures.
// Outside VS Code it is just a PromiseLike.
interface Thenable<T> extends PromiseLike<T> {}
