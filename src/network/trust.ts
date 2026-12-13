import { getCACertificates, setDefaultCACertificates } from 'node:tls';

/** Add OS roots before creating HTTP clients, preserving bundled and custom roots. */
export function trustSystemCertificates() {
  if (process.platform !== 'win32') return;
  setDefaultCACertificates([...new Set([
    ...getCACertificates('default'), ...getCACertificates('system'),
  ])]);
}
