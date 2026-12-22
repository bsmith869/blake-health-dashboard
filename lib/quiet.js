// Node's built-in SQLite is stable enough for this app and prints an
// ExperimentalWarning on first use. Swallow that one warning.
if (!globalThis.__blakeQuiet) {
  globalThis.__blakeQuiet = true;
  const emit = process.emit.bind(process);
  process.emit = function (event, warning, ...rest) {
    if (event === 'warning' && warning && warning.name === 'ExperimentalWarning') {
      return false;
    }
    return emit(event, warning, ...rest);
  };
}
