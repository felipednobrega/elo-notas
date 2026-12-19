let phase = 'Abrindo o armazenamento local…';

export const getStartupPhase = () => phase;
export function errorMessage(error) {
  if (typeof error === 'string' && error.trim()) return error;
  return error?.message || 'Não foi possível abrir os dados locais. Reabra o aplicativo.';
}

// A deadline reports an unresponsive bridge; it does not cancel native work.
// Reopening the app, rather than another concurrent initialization, is required.
export function withDeadline(task, label, milliseconds = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error('A abertura demorou mais que o esperado: ' + label + '. Reabra o Elo. Suas notas não foram apagadas.');
      error.code = 'ELO_STARTUP_TIMEOUT';
      reject(error);
    }, milliseconds);
    Promise.resolve().then(task).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export function startupStep(label, task) {
  phase = label;
  globalThis.window?.dispatchEvent(new CustomEvent('elo-startup-phase', {detail: label}));
  return withDeadline(task, label);
}
