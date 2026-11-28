import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { generateTransportTls } from '../../test/ai-transport-fixtures';
import { assertSafeTransportDiagnostics } from './diagnostics';

describe('native Node diagnostic confidentiality boundary', () => {
  it('fails closed only for explicit HTTP/HTTPS debug globs without mutating env', () => {
    for (const name of ['http', 'HTTPS', 'net,https', '*', 'h*', '*,other'])
      expect(() => assertSafeTransportDiagnostics(name)).toThrow(
        'AI_TRANSPORT_DIAGNOSTICS_UNSAFE',
      );
    for (const name of ['', 'net,tls', 'custom:transport', 'pgsql'])
      expect(() => assertSafeTransportDiagnostics(name)).not.toThrow();
  });
  it('records the Node26 direct HTTP diagnostic boundary on local-only HTTP', async () => {
    const code = `const http=require('node:http');const s=http.createServer((q,r)=>{q.resume();q.on('end',()=>r.end('{}'));});s.listen(0,'127.0.0.1',()=>{const r=http.request({host:'127.0.0.1',port:s.address().port,method:'POST',headers:{Authorization:'Bearer SYNTHETIC_NODE_DEBUG_CANARY'}},p=>{p.resume();p.on('end',()=>s.close());});r.end('[]');});`;
    const result = await promisify(execFile)(process.execPath, ['-e', code], {
      env: { ...process.env, NODE_DEBUG: 'http' },
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    expect(result.stderr).not.toContain('SYNTHETIC_NODE_DEBUG_CANARY');
  });
  it('probes HTTPS Agent options for synthetic header disclosure', async () => {
    const certs = await generateTransportTls();
    const code = `const https=require('node:https');let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{const c=JSON.parse(input);const s=https.createServer({key:c.key,cert:c.cert},(q,r)=>{q.resume();q.on('end',()=>r.end('{}'));});s.listen(0,'127.0.0.1',()=>{const r=https.request({host:'127.0.0.1',port:s.address().port,method:'POST',ca:c.ca,headers:{Authorization:'Bearer SYNTHETIC_NODE_DEBUG_CANARY'}},p=>{p.resume();p.on('end',()=>s.close());});r.end('[]');});});`;
    const stderr = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        ['-e', code],
        {
          env: { ...process.env, NODE_DEBUG: 'https' },
          timeout: 5000,
          maxBuffer: 2 * 1024 * 1024,
        },
        (error, _stdout, err) =>
          error
            ? reject(new Error('Synthetic debug probe failed'))
            : resolve(err),
      );
      child.stdin!.end(
        JSON.stringify({
          key: String(certs.api.key),
          cert: String(certs.api.cert),
          ca: certs.apiCa,
        }),
      );
    });
    expect(stderr).toContain('SYNTHETIC_NODE_DEBUG_CANARY');
  }, 30000);
});
