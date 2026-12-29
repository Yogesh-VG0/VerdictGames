import { connect } from 'node:tls';
import { pathToFileURL } from 'node:url';

const names = ['verdict.games', 'www.verdict.games'];
export function inspectCertificate(host, dial = connect, now = Date.now) {
  if (!names.includes(host)) throw Error('Unexpected public host');
  return new Promise((resolve, reject) => {
    const socket = dial({host, servername:host, port:443, rejectUnauthorized:true, minVersion:'TLSv1.2'});
    const deadline = setTimeout(() => finish(), 8000);
    let settled = false;
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      socket.destroy();
      if (result) resolve(result);
      else reject(Error('Public certificate unavailable'));
    }
    socket.once('error', () => finish());
    socket.once('close', () => finish());
    socket.once('secureConnect', () => {
      try {
        const end = Date.parse(socket.getPeerCertificate().valid_to);
        const left = end - now();
        if (!socket.authorized || !Number.isFinite(left) || left <= 0) return finish();
        finish({ host, days: Math.floor(left/86400000), expires: new Date(end).toISOString() });
      } catch { finish(); }
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await Promise.allSettled(names.map(name => inspectCertificate(name)));
  for (const [i,result] of results.entries()) {
    if (result.status === 'rejected' || result.value.days < 7) {
      console.error('::error title=Check TLS renewal::'+names[i]+' has no verified certificate with a full week remaining.');
      process.exitCode = 1;
    } else {
      console.log('Verified public TLS '+JSON.stringify(result.value));
      if (result.value.days < 14)
        console.warn('::warning title=Check TLS renewal::'+names[i]+' expires within two weeks.');
    }
  }
}
