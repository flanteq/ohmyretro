import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { testConfig, syntheticAiSummary } from '../../test/config-fixture';
import { AiSummaryRepository } from './repository';
import { SqlClock } from './clock';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import type { SummaryExecutor } from './types';

const DRIVER = String.raw`
const readline=require('node:readline');
const {Pool}=require('pg');
const {AiSummaryRepository}=require('./src/ai-summary/repository.ts');
const {SqlClock}=require('./src/ai-summary/clock.ts');
const {AiSummaryService}=require('./src/ai-summary/service.ts');
const {AiSummaryWorker}=require('./src/ai-summary/worker-engine.ts');
const {SessionService}=require('./src/auth/session.service.ts');
const {SecuritySettings}=require('./src/auth/security.settings.ts');
const lines=readline.createInterface({input:process.stdin});
let pool,worker,prepared;
lines.on('line',async(line)=>{
 try {
  if(!worker){
   const data=JSON.parse(line);pool=new Pool(data.pool);
   const sessions=new SessionService(pool,new SecuritySettings(data.config));
   const service=new AiSummaryService(new AiSummaryRepository(pool,new SqlClock()),sessions,data.config);
   worker=new AiSummaryWorker(service,{preflight:()=>Promise.resolve(),execute:()=>{throw Error('NETWORK_FORBIDDEN')}});
   prepared=await worker.prepare();process.stdout.write(JSON.stringify({stage:'ready',pid:process.pid})+'\n');
  }else{
   if(!prepared)prepared=await worker.prepare();
   const permit=prepared?await worker.intent(prepared):null;
   process.stdout.write(JSON.stringify({stage:'result',ok:!!permit,jobId:permit?.jobId})+'\n');
   await pool.end();lines.close();process.stdin.destroy();
  }
 }catch(e){process.stdout.write(JSON.stringify({stage:'failed',code:typeof e.code==='string'?e.code:'DRIVER_FAILED'})+'\n');if(pool)await pool.end();lines.close();process.stdin.destroy();process.exitCode=1;}
});`;

r3Describe(
  'R16b2 independent worker processes and healthy slot continuation',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>, service: AiSummaryService;
    const children: ChildProcessWithoutNullStreams[] = [];
    const config = () => testConfig({ ai: { summary: syntheticAiSummary() } });
    const executor: SummaryExecutor = {
      preflight: () => Promise.resolve(),
      execute: () =>
        Promise.resolve({ kind: 'success', text: 'local fixture' }),
    };
    beforeAll(async () => {
      f = await r3Fixture();
    }, 30000);
    beforeEach(async () => {
      await f.pool.query(
        'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
      );
      service = new AiSummaryService(
        new AiSummaryRepository(f.pool, new SqlClock()),
        f.sessions,
        config(),
      );
    });
    afterEach(() => {
      for (const c of children.splice(0))
        if (c.exitCode === null) c.kill('SIGKILL');
    });
    afterAll(async () => {
      await f?.close();
    });
    async function queued(personal = false) {
      const owner = await f.user('google'),
        board = await nonemptyAiBoard(f, owner, 'closed');
      if (personal)
        await service.profilePut(owner, {
          expectedRevision: '0',
          route: {
            provider: 'openai-compatible',
            model: 'personal',
            baseUrl: 'https://llm.example.invalid/v1',
            authMode: 'none',
          },
          transportMode: 'direct',
          apiKey: { operation: 'keep' },
        });
      const command = commandIntent(),
        p = await service.preview(owner, board.id, command);
      const response = await service.enqueue(owner, board.id, {
        ...command,
        previewToken: p.previewToken,
        confirmed: true,
      });
      return { owner, board, response };
    }
    it('enforces global2/lane1 with three separate Node processes racing SQL intent permits', async () => {
      await queued();
      await queued();
      await queued(true);
      const drivers = Array.from({ length: 3 }, () => {
        const child = spawn(
          process.execPath,
          [
            '-r',
            'ts-node/register/transpile-only',
            '-r',
            'tsconfig-paths/register',
            '-e',
            DRIVER,
          ],
          {
            cwd: process.cwd(),
            env: { ...process.env, TS_NODE_PROJECT: 'tsconfig.spec.json' },
            stdio: 'pipe',
          },
        );
        children.push(child);
        const lines = createInterface({ input: child.stdout });
        let stderr = '';
        child.stderr.on('data', (data: Buffer) => {
          stderr += data.toString();
        });
        let readyResolve!: (pid: number) => void,
          readyReject!: (error: Error) => void,
          resultResolve!: (value: boolean) => void,
          resultReject!: (error: Error) => void;
        const ready = new Promise<number>((resolve, reject) => {
          readyResolve = resolve;
          readyReject = reject;
        });
        const result = new Promise<boolean>((resolve, reject) => {
          resultResolve = resolve;
          resultReject = reject;
        });
        lines.on('line', (line: string) => {
          const value = JSON.parse(line) as {
            stage: string;
            pid: number;
            ok: boolean;
            code?: string;
          };
          if (value.stage === 'ready') readyResolve(value.pid);
          else if (value.stage === 'result') resultResolve(value.ok);
          else {
            const error = new Error(value.code ?? 'Worker fixture failed');
            readyReject(error);
            resultReject(error);
          }
        });
        const done = new Promise<void>((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', (code) => {
            lines.close();
            if (code === 0) resolve();
            else {
              const error = new Error(
                `Worker fixture exited ${code}: ${stderr}`,
              );
              readyReject(error);
              resultReject(error);
              reject(error);
            }
          });
        });
        // Install handlers now so a compiler/startup failure cannot become an
        // unhandled rejected promise while other workers are still preparing.
        void ready.catch(() => {});
        void result.catch(() => {});
        void done.catch(() => {});
        child.stdin.write(
          JSON.stringify({ pool: f.config, config: config() }) + '\n',
        );
        return { child, ready, result, done };
      });
      const pids = await Promise.all(drivers.map((d) => d.ready));
      expect(new Set(pids).size).toBe(3);
      for (const d of drivers) d.child.stdin.end('go\n');
      const permits = await Promise.all(drivers.map((d) => d.result));
      await Promise.all(drivers.map((d) => d.done));
      expect(permits.filter(Boolean)).toHaveLength(2);
      const counts = (
        await f.observer.query<{ n: number; lanes: number }>(
          "SELECT count(*)::int n,count(DISTINCT route_snapshot->>'budgetScope')::int lanes FROM ai_summary_jobs WHERE state='running'",
        )
      ).rows[0];
      expect(counts).toEqual({ n: 2, lanes: 2 });
    });
    it('releases a healthy preparation lease on slot denial and immediately uses a freed slot', async () => {
      await queued();
      await queued(true);
      await queued(true);
      const workers = Array.from(
        { length: 3 },
        () => new AiSummaryWorker(service, executor),
      );
      const prepared = await Promise.all(workers.map((w) => w.prepare()));
      expect(prepared.every(Boolean)).toBe(true);
      const permits = await Promise.all(
        workers.map((w, i) => w.intent(prepared[i]!)),
      );
      expect(permits.filter(Boolean)).toHaveLength(2);
      const waiting = permits.findIndex((p) => p === null),
        running = permits.findIndex(Boolean);
      const row = (
        await f.observer.query<{ lease_owner: string | null }>(
          'SELECT lease_owner FROM ai_summary_jobs WHERE id=$1',
          [prepared[waiting]!.job.id],
        )
      ).rows[0];
      expect(row.lease_owner).toBeNull();
      await workers[running].finish(permits[running]!, {
        kind: 'permanent',
        code: 'AI_GENERATION_FAILED',
      });
      const retried = await workers[waiting].prepare();
      expect(retried?.job.id).toBe(prepared[waiting]!.job.id);
      expect(await workers[waiting].intent(retried!)).not.toBeNull();
    });
    it('skips an occupied default lane even when a ready personal retry has more recent attempt history', async () => {
      const shared = await queued(),
        first = new AiSummaryWorker(service, executor);
      const a = await first.prepare();
      const occupied = await first.intent(a!);
      expect(occupied?.jobId).toBe(shared.response.receipt.jobId);
      await f.pool.query(
        "UPDATE ai_summary_jobs SET attempt_started_at=clock_timestamp()-interval '30 seconds' WHERE id=$1",
        [occupied!.jobId],
      );
      const personal = await queued(true),
        second = new AiSummaryWorker(service, executor);
      const b = await second.prepare(),
        permit = await second.intent(b!);
      await second.finish(permit!, {
        kind: 'definiteRetry',
        notBefore: new Date(Date.now() + 60000).toISOString(),
        code: 'AI_UPSTREAM_TEMPORARY',
      });
      const blocked = await queued();
      await f.pool.query(
        "UPDATE ai_summary_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [personal.response.receipt.jobId],
      );
      const c = await second.prepare();
      expect(c?.job.id).toBe(personal.response.receipt.jobId);
      expect(await second.intent(c!)).not.toBeNull();
      expect(
        (
          await f.observer.query<{ state: string }>(
            'SELECT state FROM ai_summary_jobs WHERE id=$1',
            [blocked.response.receipt.jobId],
          )
        ).rows[0].state,
      ).toBe('waiting');
    });
  },
);
