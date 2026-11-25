import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const id = randomUUID();
const profile = new URL(`../../../.cache/p2-identity-${id}/`, import.meta.url);
const executable = fileURLToPath(
  new URL('../src-tauri/target/debug/novelos-desktop.exe', import.meta.url),
);
const inactive = { active: false, expiresIn: 0 };
await mkdir(profile);

async function until(check) {
  for (let attempt = 0; attempt < 65; attempt++) {
    const result = await check();
    if (result) return result;
    await pause(150);
  }
  throw new Error('Timed out waiting for the synthetic desktop');
}

async function launch(label, check, force = false, observeHost) {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((ok, fail) => server.once('listening', ok).once('error', fail));
  const { port } = server.address();
  await new Promise((ok) => server.close(ok));
  const app = spawn(executable, ['--synthetic-identity', id], {
    windowsHide: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: fileURLToPath(new URL(label, profile)),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1`,
    },
  });
  const exit = new Promise((ok, fail) =>
    app.once('exit', (code) => ok({ code })).once('error', fail),
  );
  const sockets = [];
  const list = `http://127.0.0.1:${port}/json/list`;
  const fetchLocal = () => fetch(list, { signal: AbortSignal.timeout(500) });
  try {
    const tabs = await until(async () => {
      try {
        const pages = (await (await fetchLocal()).json()).filter(
          (target) => target.type === 'page' && target.url.startsWith('http://tauri.localhost/'),
        );
        return pages.length === 2 && pages;
      } catch {
        return false;
      }
    });
    const invokes = await Promise.all(
      tabs.map(async (tab) => {
        const ws = new WebSocket(tab.webSocketDebuggerUrl);
        sockets.push(ws);
        await new Promise((ok, fail) => {
          ws.onopen = ok;
          ws.onerror = fail;
        });
        let serial = 0;
        const command = (method, params) =>
          new Promise((ok, fail) => {
            const id = ++serial;
            const timer = setTimeout(() => fail(new Error('WebView evaluation timed out')), 6000);
            function handle(event) {
              const packet = JSON.parse(event.data);
              if (packet.id !== id) return;
              clearTimeout(timer);
              ws.removeEventListener('message', handle);
              if (packet.error) fail(new Error(packet.error.message));
              else if (packet.result?.exceptionDetails)
                fail(new Error(packet.result.result.description));
              else ok(method === 'Runtime.evaluate' ? packet.result?.result?.value : packet.result);
            }
            ws.addEventListener('message', handle);
            ws.send(
              JSON.stringify({
                id,
                method,
                params,
              }),
            );
          });
        const evaluate = (expression) =>
          command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        await until(() =>
          evaluate(
            'document.readyState === "complete" && typeof window.__TAURI__?.core?.invoke === "function"',
          ),
        );
        const invoke = (action, request) =>
          evaluate(
            `window.__TAURI__.core.invoke('desktop_identity',${JSON.stringify({ action, request })})`,
          );
        invoke.evaluate = evaluate;
        invoke.command = command;
        let nextDialog;
        ws.addEventListener('message', (event) => {
          const packet = JSON.parse(event.data);
          if (packet.method !== 'Page.javascriptDialogOpening') return;
          const accept = nextDialog !== undefined && packet.params.message === nextDialog;
          nextDialog = undefined;
          ws.send(
            JSON.stringify({
              id: ++serial,
              method: 'Page.handleJavaScriptDialog',
              params: { accept },
            }),
          );
        });
        ws.send(JSON.stringify({ id: ++serial, method: 'Page.enable' }));
        invoke.confirm = (message) => {
          nextDialog = message;
        };
        return invoke;
      }),
    );
    await check(...invokes);
    observeHost?.(app.pid);
  } finally {
    for (const ws of sockets) ws.close();
    if (force) app.kill();
    else {
      const script = `$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class NovelOSQaWindows {
    delegate bool Visit(IntPtr handle, IntPtr ignored);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit callback, IntPtr ignored);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out uint process);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr handle, StringBuilder text, int size);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr handle, uint message, IntPtr w, IntPtr l);
    public static int Close(uint process) {
        int count = 0;
        EnumWindows((handle, ignored) => {
            uint owner;
            GetWindowThreadProcessId(handle, out owner);
            if (owner != process) return true;
            var title = new StringBuilder(128);
            GetWindowText(handle, title, title.Capacity);
            if ((title.ToString() == "NovelOS" || title.ToString() == "NovelOS synthetic identity test") &&
                PostMessage(handle, 0x10, IntPtr.Zero, IntPtr.Zero)) count++;
            return true;
        }, IntPtr.Zero);
        return count;
    }
}
'@
 if ([NovelOSQaWindows]::Close(${app.pid}) -eq 0) { throw 'No QA windows found' }`;
      const close = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { windowsHide: true, encoding: 'utf8', timeout: 10000 },
      );
      if (close.status !== 0) console.error('Window close helper:', close.error ?? close.stderr);
    }
    const result = await Promise.race([exit, pause(8000).then(() => null)]);
    if (!result) {
      app.kill();
      await exit;
      throw new Error('Synthetic desktop did not close gracefully');
    }
    if (!force) assert.equal(result.code, 0);
    else assert.notEqual(result.code, 0);
    await until(async () => {
      try {
        await fetchLocal();
        return false;
      } catch (error) {
        return error.cause?.code === 'ECONNREFUSED';
      }
    });
  }
}

const closeout = process.argv.includes('--closeout');
const archive = process.argv.includes('--archive');
const blueprints = process.argv.includes('--blueprints');
const story = process.argv.includes('--story');
const research = process.argv.includes('--research');
if (process.argv.includes('--spatial')) {
  await launch('spatial', async (a) => {
    const selected = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
    const expression = (text) => a.evaluate(text);
    const press = async (selector) => {
      const target = selected(selector);
      try {
        await until(() => expression(`!!${target} && !${target}.closest('[hidden]') && !${target}.disabled`));
      } catch (error) {
        const visible = await expression(`document.querySelector('main')?.innerText`);
        throw new Error(`Spatial control did not become available: ${selector}\n${visible}`, { cause: error });
      }
      await expression(`${target}.focus(); ${target}.click(); true`);
    };
    await expression(`location.hash = '/overview'; true`);
    assert.equal((await a('begin')).active, true);
    const project = await a('workspace', { op: 'project.create', name: '雾港空间测试', commandId: randomUUID() });
    const scope = { projectId: project.project_id, branchId: project.branch_id };
    const save = (kind, title, order, references) => a('workspace', {
      ...scope, op: 'story.save', id: null, expected: 0, commandId: randomUUID(),
      draft: { kind, title, order, references, notes: '' },
    });
    const person = await save('character', '守港人', null, {});
    const event = await save('narrative_event', '封港命令', 1, { participants: [person.id] });
    const alternate = await a('workspace', {
      op: 'branch.create', projectId: scope.projectId, expected: 1, name: '空白分支', commandId: randomUUID(),
    });
    await press('.creative-workspace > header button');
    await until(() => expression(`document.querySelector('main').textContent.includes('本机作者会话已连接')`));
    await press('.spatial-anchor-works');
    await press('#spatial-detail li button');
    await until(() => expression(`${selected('.spatial-toolbar select')}?.value === ${JSON.stringify(scope.branchId)}`));
    await press('.spatial-anchor-works');
    await press('[aria-controls="spatial-kind-character"]');
    const personButton = `[data-story-origin="${person.id}"]`;
    await press(personButton);
    const eventButton = `[data-story-origin="incoming:participants:${event.id}"]`;
    await press(eventButton);
    const eventLink = `.spatial-objects a[href="#/timeline?id=${event.id}&version=1"]`;
    await press(eventLink);
    await until(() => expression(`document.querySelector('.story-workspace')?.textContent.includes('封港命令')`));
    await expression('history.back(); true');
    await until(() => expression(`document.activeElement === ${selected(eventLink)}`));
    await press('.spatial-objects > button');
    await until(() => expression(`document.activeElement === ${selected(eventButton)}`));
    await press('.spatial-objects > button');
    await until(() => expression(`document.activeElement === ${selected(personButton)}`));
    await expression(`(() => {
      const select = ${selected('.spatial-toolbar select')};
      select.value = ${JSON.stringify(alternate.branch_id)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await until(() => expression(`${selected('.spatial-toolbar select')}?.value === ${JSON.stringify(alternate.branch_id)}`));
    await press('.spatial-anchor-works');
    await press('[aria-controls="spatial-kind-character"]');
    await until(() => expression(`${selected('#spatial-kind-character')}?.textContent.includes('暂无档案。')`));
    assert.equal(await expression(`!!${selected(personButton)}`), false);
  });
  console.log('PASS: Spatial story groups, relationship and workbench navigation, return focus, and branch isolation.');
} else if (process.argv.includes('--backend-job')) {
  let backendPid;
  let scope;
  const content = 'Synthetic draft saved before host termination.';
  await launch(
    'job-first',
    async (a) => {
      assert.equal((await a('begin')).active, true);
      const created = await a('workspace', {
        op: 'project.create',
        commandId: randomUUID(),
        name: 'Backend lifecycle QA',
      });
      scope = { projectId: created.project_id, branchId: created.branch_id };
      const saved = await a('workspace', {
        op: 'draft.save',
        ...scope,
        expected: 0,
        commandId: randomUUID(),
        content,
      });
      assert.equal(saved.version, 1);
    },
    true,
    (hostPid) => {
      assert.ok(Number.isSafeInteger(hostPid) && hostPid > 0);
      const query = `Get-CimInstance Win32_Process -Filter "ParentProcessId = ${hostPid} AND Name = 'python.exe'" | Select-Object -ExpandProperty ProcessId`;
      const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', query], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 10000,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout.trim(), /^\d+$/);
      backendPid = Number(result.stdout.trim());
      process.kill(backendPid, 0);
    },
  );
  await until(() => {
    try {
      process.kill(backendPid, 0);
      return false;
    } catch (error) {
      if (error.code === 'ESRCH') return true;
      throw error;
    }
  });
  await launch('job-restart', async (a) => {
    assert.deepEqual(await a('status'), inactive);
    assert.equal((await a('begin')).active, true);
    assert.deepEqual(await a('workspace', { op: 'draft.current', ...scope }), {
      version: 1,
      content,
    });
  });
  console.log(
    'PASS: isolated WebView2 host force-stop reclaimed its backend PID and preserved the committed draft.',
  );
} else if (research || story || blueprints || archive || closeout || process.argv.includes('--workspace')) {
  let scope;
  const button = (label) =>
    `[...document.querySelectorAll('button')].find((node) => node.textContent.trim() === ${JSON.stringify(label)})`;
  async function click(api, label) {
    await until(() => api.evaluate(`Boolean(${button(label)} && !${button(label)}.disabled)`));
    await api.evaluate(`${button(label)}.click(); true`);
  }
  async function value(api, selector, text) {
    await until(() => api.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`));
    await api.evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, ${JSON.stringify(text)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
  }
  const waitText = (api, text) =>
    until(() => api.evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`));
  if (research) {
    const title = '雾港领航日志';
    const original = '东航道涨潮时通行。';
    const revised = '西航道只在平潮时通行。';
    let scope;
    let saved;
    await launch('research', async (a) => {
      await a.evaluate(`location.hash = '/projects'; true`);
      await waitText(a, '本机作者会话已连接');
      await value(a, 'input[name=name]', '雾港研究测试');
      await click(a, '创建作品');
      await waitText(a, '普通草稿');
      const [project] = await a('workspace', { op: 'project.list' });
      const [branch] = await a('workspace', { op: 'branch.list', projectId: project.id });
      scope = { projectId: project.id, branchId: branch.id };
      await click(a, '研究资料');
      await waitText(a, '当前分支暂无研究资料。');
      await value(a, 'input[name=research-title]', title);
      await value(a, 'input[name=research-source]', '合成港务档案');
      await value(a, 'textarea[name=research-excerpt]', original);
      await click(a, '保存资料版本');
      await waitText(a, '资料版本 1 · 待验证');
      await value(a, 'textarea[name=research-excerpt]', revised);
      await click(a, '保存资料版本');
      await waitText(a, '资料版本 2 · 待验证');
      await click(a, '查看旧版本');
      await until(() => a.evaluate(`Array.from(document.querySelectorAll('details textarea[readonly]')).some(item => item.value === ${JSON.stringify(original)})`));
      await value(a, 'input[type=search]', '东航道');
      await click(a, '搜索');
      await waitText(a, '没有匹配的资料。');
      await value(a, 'input[type=search]', '西航道');
      await click(a, '搜索');
      await until(() => a.evaluate(`document.querySelector('.story-records button')?.textContent.includes(${JSON.stringify(title)})`));
      [saved] = await a('workspace', { op: 'research.search', ...scope, query: '西航道', after: null });
      assert.equal(saved.excerpt, revised);
      await a.evaluate(`document.querySelector('a[href="#/research"]').click(); true`);
      await until(() => a.evaluate(`location.hash === '#/research' && document.querySelector('section[aria-label="研究资料"]')?.getClientRects().length > 0 && document.querySelector('nav[aria-label="作品视图"]').getClientRects().length === 0`));
      assert.equal(await a.evaluate(`document.querySelector('textarea[name=research-excerpt]').value`), revised);
      await a.evaluate(`document.querySelector('a[href="#/projects"]').click(); true`);
      await until(() => a.evaluate(`location.hash === '#/projects' && !document.querySelector('nav[aria-label="作品视图"]').hidden`));
      const fork = await a('workspace', { op: 'branch.create', projectId: project.id, expected: project.version, name: '研究隔离测试', commandId: randomUUID() });
      assert.deepEqual(await a('workspace', { op: 'research.search', ...scope, branchId: fork.branch_id, query: '', after: null }), []);
      for (const width of [1050, 640]) {
        await a.command('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false });
        assert.equal(await a.evaluate(`(() => { const panel = document.querySelector('section[aria-label="研究资料"]'); return panel.scrollWidth <= panel.clientWidth + 1; })()`), true);
        const { data } = await a.command('Page.captureScreenshot', { format: 'png' });
        await writeFile(new URL(`research-${width}.png`, profile), Buffer.from(data, 'base64'));
      }
      await a.command('Emulation.clearDeviceMetricsOverride', {});
    });
    await launch('research-restart', async (a) => {
      await a('begin');
      const results = await a('workspace', { op: 'research.search', ...scope, query: '西航道', after: null });
      assert.deepEqual(results, [saved]);
      const old = await a('workspace', { op: 'research.read', ...scope, id: saved.id, version: 1 });
      assert.equal(old.excerpt, original);
    });
    console.log(`PASS: WebView2 research creation, revision, history, search, branch isolation, narrow layout and restart; ${fileURLToPath(profile)}`);
  } else if (story) {
    let scope;
    let character;
    let manuscriptTarget;
    await launch('story', async (a) => {
      await a.evaluate(`location.hash = '/projects'; true`);
      await waitText(a, '本机作者会话已连接');
      await value(a, 'input[name=name]', '雾港故事测试');
      await click(a, '创建作品');
      await waitText(a, '普通草稿');
      const [project] = await a('workspace', { op: 'project.list' });
      const [branch] = await a('workspace', { op: 'branch.list', projectId: project.id });
      scope = { projectId: project.id, branchId: branch.id };
      await click(a, '故事档案');
      const save = async (title, version, order) => {
        await value(a, 'input[name=story-title]', title);
        if (order !== undefined) await value(a, 'input[name=story-order]', String(order));
        await click(a, '保存档案');
        await waitText(a, `已保存版本 ${version}`);
      };
      await save('守港人', 1);
      [character] = await a('workspace', { op: 'story.list', ...scope, after: null });
      await save('守港人·修订', 2);
      await click(a, '查看旧版本');
      await waitText(a, '版本 1 · 守港人');
      await click(a, '时间线事件');
      await save('航线开放', 1, 20);
      await click(a, '新建档案');
      await save('港口封锁', 1, 10);
      assert.deepEqual(await a.evaluate(`Array.from(document.querySelectorAll('.story-records li button span'), item => item.textContent)`), ['10 · 港口封锁', '20 · 航线开放']);
      for (const width of [1050, 640]) {
        await a.command('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false });
        assert.equal(await a.evaluate(`(() => { const panel = document.querySelector('.story-workspace'); return panel.scrollWidth <= panel.clientWidth + 1; })()`), true);
        const { data } = await a.command('Page.captureScreenshot', { format: 'png' });
        await writeFile(new URL(`story-${width}.png`, profile), Buffer.from(data, 'base64'));
      }
      await a.command('Emulation.clearDeviceMetricsOverride', {});
      if (process.argv.includes('--no-model')) {
        await click(a, '章节');
        await save('雾港起航', 1, 1);
        await value(a, 'textarea[name=writer-brief]', '从领航员的视角写港口开航。');
        await click(a, '生成章节建议');
        await waitText(a, '本机模型不可用，或未返回有效建议。可以继续手动整理。');
        const [chapter] = (await a('workspace', { op: 'story.list', ...scope, after: null })).filter(({ kind }) => kind === 'chapter');
        assert.equal(chapter.version, 1);
        assert.equal(chapter.notes, '');
        manuscriptTarget = { ...scope, id: chapter.id, version: chapter.version };
        await value(a, 'textarea[name=chapter-manuscript]', '雾港打开了第一道闸门。');
        await click(a, '保存章节正文');
        await waitText(a, '正文版本 1');
        await value(a, 'textarea[name=chapter-manuscript]', '领航员听见闸门后方传来的潮声。');
        await click(a, '保存章节正文');
        await waitText(a, '正文版本 2');
        await click(a, '查看旧正文');
        await until(() => a.evaluate(`Array.from(document.querySelectorAll('.story-history textarea[readonly]')).some(item => item.value === '雾港打开了第一道闸门。')`));
      }
      const fork = await a('workspace', { op: 'branch.create', projectId: project.id, expected: project.version, name: '故事隔离测试', commandId: randomUUID() });
      assert.deepEqual(await a('workspace', { op: 'story.list', ...scope, branchId: fork.branch_id, after: null }), []);
      assert.deepEqual(await a('workspace', { op: 'proposal.list', ...scope }), []);
    });
    await launch('story-restart', async (a) => {
      await a('begin');
      const saved = await a('workspace', { op: 'story.read', ...scope, id: character.id, version: 2 });
      assert.equal(saved.title, '守港人·修订');
      if (manuscriptTarget) {
        const manuscript = await a('workspace', { op: 'story.manuscriptRead', ...manuscriptTarget, revision: null });
        assert.deepEqual(manuscript, { revision: 2, content: '领航员听见闸门后方传来的潮声。' });
      }
    });
    console.log(`PASS: Story drafts, version readback, timeline order, narrow layout and restart; ${fileURLToPath(profile)}`);
  } else if (blueprints) {
    let scope;
    let blueprintId;
    let replacement;
    const plan = '雾港封航后走私线浮现，仍不引入魔法。';
    await launch('blueprints', async (a) => {
      await a.evaluate(`location.hash = '/projects'; true`);
      await waitText(a, '本机作者会话已连接');
      await value(a, 'input[name=name]', '雾港蓝图测试');
      await click(a, '创建作品');
      await waitText(a, '普通草稿');
      const [project] = await a('workspace', { op: 'project.list' });
      const [branch] = await a('workspace', { op: 'branch.list', projectId: project.id });
      scope = { projectId: project.id, branchId: branch.id };
      const mutateBlueprint = (op, fields) =>
        a('workspace', { op, ...scope, ...fields, commandId: randomUUID() });
      const candidate = await mutateBlueprint('blueprint.create', { sourceText: '雾港旧航线。' });
      const candidateScope = { blueprintId: candidate.id };
      const analysis = await mutateBlueprint('blueprint.analyze', {
        ...candidateScope,
        expected: candidate.version,
        intents: [{ content: '雾港旧航线。', source_text: '雾港旧航线。', classification: 'EXPLICIT', confidence: 1 }],
      });
      const proposed = await mutateBlueprint('blueprint.propose', {
        ...candidateScope,
        expected: analysis.version,
        directions: ['旧航线重开', '保留海上封锁'].map((title) => ({
          title, premise: '雾港旧航线', potential: '航权冲突', risks: ['节奏'], questions: [],
          intent_ids: [analysis.intents[0].id],
        })),
      });
      const confirmed = await mutateBlueprint('blueprint.confirm', {
        ...candidateScope, expected: proposed.version, selected: [proposed.directions[0].id],
        text: '旧航线重开。', confirmed: true,
      });
      replacement = { id: confirmed.id, version: confirmed.version };
      await click(a, '创意蓝图');
      await until(() =>
        a.evaluate(`!document.querySelector('.blueprint-workspace textarea')?.disabled`),
      );
      await value(a, '.blueprint-workspace textarea', '雾港。禁止魔法。');
      await click(a, '创建蓝图草稿');
      if (process.argv.includes('--no-model')) {
        await click(a, '生成意图建议');
        await waitText(a, '本机模型不可用，或未返回有效建议。可以继续手动整理。');
      }
      await value(a, '.blueprint-workspace fieldset textarea', '雾港。');
      await click(a, '保存意图分类');
      await waitText(a, '手动整理方向');
      const groups = '.blueprint-workspace form:has(.blueprint-choices) fieldset';
      for (let index = 0; index < 2; index++) {
        const field = `${groups}:nth-of-type(${index + 1})`;
        await value(a, `${field} input:not([type=checkbox])`, ['封航', '走私'][index]);
        await value(a, `${field} label:nth-of-type(2) textarea`, '雾港停止通航');
        await value(a, `${field} label:nth-of-type(3) textarea`, '探索封锁中的利益冲突');
        await value(a, `${field} label:nth-of-type(4) textarea`, '避免节奏拖延');
        await a.evaluate(
          `document.querySelector(${JSON.stringify(`${field} input[type=checkbox]`)}).click(); true`,
        );
      }
      await click(a, '保存方向候选');
      await waitText(a, '选择此方向');
      await a.evaluate(
        `document.querySelectorAll('.blueprint-directions input[type=checkbox]').forEach(input => input.click()); true`,
      );
      await value(a, '.blueprint-workspace form textarea', plan);
      a.confirm('确认此创意蓝图？这不会修改正史。');
      await click(a, '确认所选方向');
      await waitText(a, '作者确认的蓝图');
      const item = (await a('workspace', { op: 'blueprint.list', ...scope })).find(
        ({ id }) => id !== replacement.id,
      );
      blueprintId = item.id;
      assert.deepEqual(await a('workspace', { op: 'proposal.list', ...scope }), []);
      assert.equal(
        await a.evaluate(`(() => {
        const panel = document.querySelector('.blueprint-workspace');
        return panel.scrollWidth <= panel.clientWidth + 1;
      })()`),
        true,
      );
      await a.evaluate(`(() => {
        const select = [...document.querySelectorAll('.blueprint-workspace select')].find(
          (input) => input.options[0]?.textContent === '选择已确认的蓝图',
        );
        select.value = ${JSON.stringify(replacement.id)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      a.confirm('用所选蓝图取代当前蓝图？旧蓝图会保留。');
      await click(a, '确认取代');
      await waitText(a, `已取代 · 版本 ${item.version + 1}`);
      a.confirm('归档此蓝图？归档后只能查看，历史版本将保留。');
      await click(a, '归档蓝图');
      await waitText(a, `已归档 · 版本 ${item.version + 2}`);
      assert.equal(await a.evaluate(`Boolean(${button('归档蓝图')})`), false);
      assert.deepEqual(await a('workspace', { op: 'proposal.list', ...scope }), []);
    });
    await launch('blueprints-restart', async (a) => {
      assert.deepEqual(await a('status'), inactive);
      await a('begin');
      const saved = await a('workspace', { op: 'blueprint.read', ...scope, blueprintId });
      assert.equal(saved.status, 'ARCHIVED');
      assert.deepEqual(saved.replacement, replacement);
      assert.equal(saved.confirmed_text, plan);
      assert.equal(saved.selected.length, 2);
      assert.equal(saved.anchors[0].direction_ids.length, 2);
    });
    console.log(
      'PASS: WebView2 manual intent, combined confirmation, supersession, archival, no approval write, restart readback.',
    );
  } else if (archive) {
    await launch('archive', async (a) => {
      await a.evaluate(`location.hash = '/projects'; true`);
      await waitText(a, '本机作者会话已连接');
      await value(a, 'input[name=name]', '作品归档测试');
      await click(a, '创建作品');
      await waitText(a, '普通草稿');
      await value(a, 'textarea', '归档仍可读的草稿');
      await click(a, '保存草稿');
      await waitText(a, '已保存为版本 1');
      await a.evaluate(`document.querySelector('.creative-workspace details').open = true; true`);
      a.confirm('归档此作品？所有分支将变为只读。');
      await click(a, '归档作品');
      await waitText(a, '作品已归档');
      assert.equal(await a.evaluate(`document.querySelector('textarea').readOnly`), true);
      assert.equal(
        await a.evaluate(`document.querySelector('textarea').value`),
        '归档仍可读的草稿',
      );
      a.confirm('恢复此作品的编辑权限？');
      await click(a, '恢复作品编辑');
      await until(() => a.evaluate(`!document.querySelector('textarea').readOnly`));
      await value(a, 'textarea', '恢复后继续写作');
      await click(a, '保存草稿');
      await waitText(a, '已保存为版本 2');
    });
    console.log('PASS: WebView2 project archive, read-only draft and unarchive followed by save.');
  } else if (closeout) {
    assert.ok(process.env.NOS_MEDIA_FIXTURES, 'NOS_MEDIA_FIXTURES is required');
    const downloadPath = fileURLToPath(new URL('downloads/', profile));
    await mkdir(downloadPath);
    await launch('closeout', async (a) => {
      await a.evaluate(`location.hash = '/projects'; true`);
      await waitText(a, '本机作者会话已连接');
      await value(a, 'input[name=name]', '雾港航线（合成）');
      await click(a, '创建作品');
      await waitText(a, '普通草稿');
      const [project] = await a('workspace', { op: 'project.list' });
      const branchId = await a.evaluate(`document.querySelector('select').value`);
      const content = '# 雾港航线\n\n合成草稿，版本 1。\n';
      await a.evaluate(`(() => {
        window.qaSaveToneStarts = 0;
        const original = OscillatorNode.prototype.start;
        OscillatorNode.prototype.start = function (...args) {
          const result = original.apply(this, args);
          window.qaSaveToneStarts += 1;
          return result;
        };
        return true;
      })()`);
      assert.equal(
        await a.evaluate(`document.querySelector('.work-editor input[type=checkbox]').checked`),
        false,
      );
      await value(a, 'textarea', content);
      await click(a, '保存草稿');
      await waitText(a, '已保存为版本 1');
      assert.equal(await a.evaluate('window.qaSaveToneStarts'), 0);
      await a.command('Page.setDownloadBehavior', { behavior: 'allow', downloadPath });
      await click(a, '导出已保存版本');
      const file = await until(async () =>
        (await readdir(downloadPath)).find((entry) => entry.endsWith('-v1.md')),
      );
      assert.deepEqual(await readFile(join(downloadPath, file)), Buffer.from(content, 'utf8'));
      await a.evaluate(`document.querySelector('.work-editor input[type=checkbox]').click(); true`);
      await value(a, 'textarea', `${content}\n提示音测试。`);
      await click(a, '保存草稿');
      await waitText(a, '已保存为版本 2');
      assert.equal(await a.evaluate('window.qaSaveToneStarts'), 1);
      const png = await readFile(join(process.env.NOS_MEDIA_FIXTURES, 'fog_harbor_map.png'));
      await a('workspace', {
        op: 'asset.import',
        projectId: project.id,
        branchId,
        commandId: randomUUID(),
        base64: png.toString('base64'),
      });
      await click(a, '素材');
      await until(() =>
        a.evaluate(`(() => {
        const img = document.querySelector('.media-thumbnail');
        return img?.naturalWidth > 0 && Math.max(img.naturalWidth, img.naturalHeight) <= 96;
      })()`),
      );
    });
    console.log(
      'PASS: WebView2 PNG thumbnail, byte-exact UTF-8 Markdown download, muted and enabled save cue.',
    );
  } else {
    await launch(
      'workspace-first',
      async (a, b) => {
        assert.equal(
          await b.evaluate(
            `window.__TAURI__.core.invoke('desktop_identity',{action:'workspace',request:{op:'project.list'}}).catch(String)`,
          ),
          'SESSION_REQUIRED',
        );
        await a.evaluate(`location.hash = '/projects'; true`);
        await waitText(a, '本机作者会话已连接');
        await value(
          a,
          'input[name=name]',
          process.env.NOS_MEDIA_FIXTURES ? '雾港航线（合成）' : 'WebView 合成作品',
        );
        await click(a, '创建作品');
        await waitText(a, '普通草稿');
        await a.evaluate(`document.querySelector('.creative-workspace details').open = true; true`);
        await value(a, 'details form:nth-of-type(2) input', '合成分支');
        await click(a, '创建空分支');
        await until(() =>
          a.evaluate(
            `[...document.querySelectorAll('select option')].some((o) => o.text === '合成分支')`,
          ),
        );
        const [project] = await a('workspace', { op: 'project.list' });
        const branches = await a('workspace', { op: 'branch.list', projectId: project.id });
        scope = {
          projectId: project.id,
          branchId: branches.find((entry) => entry.name === '合成分支').id,
        };
        await a.evaluate(
          `(() => { const select = document.querySelector('select'); select.value = ${JSON.stringify(scope.branchId)}; select.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`,
        );
        await until(() =>
          a.evaluate(
            `document.querySelector('select').value === ${JSON.stringify(scope.branchId)} && !document.querySelector('select').disabled`,
          ),
        );
        await value(a, 'textarea', '合成第一稿');
        await click(a, '保存草稿');
        await waitText(a, '已保存为版本 1');
        await click(a, '创建快照');
        await waitText(a, '已保存为版本 2');
        await value(a, 'textarea', '合成第二稿');
        await click(a, '保存草稿');
        await waitText(a, '已保存为版本 3');
        await click(a, '版本历史');
        await click(a, '对比版本 1');
        await waitText(a, '合成第二稿');
        a.confirm('以版本 1 的正文创建新版本？');
        await click(a, '恢复为新版本');
        await waitText(a, '已保存为版本 4');
        assert.deepEqual(await a('workspace', { op: 'draft.current', ...scope }), {
          version: 4,
          content: '合成第一稿',
        });
        assert.deepEqual(
          await a('workspace', {
            op: 'draft.current',
            projectId: project.id,
            branchId: branches[0].id,
          }),
          { version: 0, content: '' },
        );
        assert.equal((await b('begin')).active, true);
        assert.deepEqual(await b('workspace', { op: 'draft.current', ...scope }), {
          version: 4,
          content: '合成第一稿',
        });
        if (process.env.NOS_MEDIA_FIXTURES) {
          const samples = [
            ['fog_harbor_cover.jpg', 'img'],
            ['fog_harbor_map.png', 'img'],
            ['fog_harbor_demo.mp4', 'video'],
            ['fog_harbor_sample.wav', 'audio'],
            ['fog_harbor_sample.ogg', 'audio'],
          ];
          await click(a, '素材');
          for (const [name, tag] of samples) {
            const blob = await readFile(join(process.env.NOS_MEDIA_FIXTURES, name));
            const bytes = JSON.stringify(blob.toString('base64'));
            const previous = (await a('workspace', { op: 'asset.list', ...scope })).map(
              (x) => x.id,
            );
            await a.evaluate(`(() => {
            const input = document.querySelector('input[type=file]');
            const files = new DataTransfer();
            files.items.add(new File([Uint8Array.from(atob(${bytes}), c => c.charCodeAt(0))], ${JSON.stringify(name)}));
            input.files = files.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          })()`);
            const asset = await until(async () =>
              (await a('workspace', { op: 'asset.list', ...scope })).find(
                (x) => !previous.includes(x.id),
              ),
            );
            const selector = `section[aria-label="分支素材"] li`;
            await until(() =>
              a.evaluate(`(() => {
            const item = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent.includes(${JSON.stringify(asset.id)}));
            const button = item?.querySelector('button');
            if (!button || button.disabled) return false;
            button.click();
            return true;
          })()`),
            );
            await until(() =>
              a.evaluate(`(() => {
            const media = document.querySelector('section[aria-label="分支素材"] ${tag}${tag === 'img' ? '.media-preview' : ''}');
            return !!media && (${tag === 'img'} ? media.naturalWidth > 0 : media.readyState >= 2);
          })()`),
            );
            assert.equal(
              await a.evaluate(
                `window.__TAURI__.core.invoke('desktop_identity', ${JSON.stringify({ action: 'workspace', request: { op: 'asset.read', ...scope, branchId: branches[0].id, assetId: asset.id, version: 1 } })}).catch(String)`,
              ),
              'NOT_FOUND',
            );
            console.log(`PASS: WebView2 decoded ${name}; cross-branch read denied`);
          }
        }
        await click(a, '审批中心');
        const approvals = 'section[aria-label="审批中心"]';
        await a.evaluate(
          `(() => { const s = document.querySelector(${JSON.stringify(`${approvals} form select`)}); s.value = 'batch'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`,
        );
        await value(a, `${approvals} textarea`, '合成正史');
        await value(a, `${approvals} label:nth-of-type(3) textarea`, '合成受保护记忆');
        await click(a, '建立提案草稿');
        await click(a, '提交审批');
        await click(a, '开始审查');
        a.confirm('批准？');
        await click(a, '批准');
        await waitText(a, '已批准，未执行');
        a.confirm('执行已批准变更？');
        await click(a, '执行已批准变更');
        await waitText(a, '已执行 · 高风险 · 2 个目标');
        await value(a, `${approvals} textarea`, '拒绝样本');
        await value(a, `${approvals} label:nth-of-type(3) textarea`, '拒绝样本');
        await click(a, '建立提案草稿');
        await click(a, '提交审批');
        await click(a, '开始审查');
        await click(a, '拒绝');
        await waitText(a, '已拒绝 · 高风险');
        await value(a, `${approvals} textarea`, '撤销样本');
        await value(a, `${approvals} label:nth-of-type(3) textarea`, '撤销样本');
        await click(a, '建立提案草稿');
        await click(a, '撤销');
        await waitText(a, '已撤销 · 高风险');
        await click(a, '断开会话');
        await waitText(a, '作者会话未连接');
        assert.equal(
          await a.evaluate(
            `document.querySelector('textarea') === null && !document.body.innerText.includes(${JSON.stringify(process.env.NOS_MEDIA_FIXTURES ? '雾港航线（合成）' : 'WebView 合成作品')})`,
          ),
          true,
        );
        assert.equal((await b('status')).active, true);
      },
      true,
    );
    await launch(
      'workspace-restart',
      async (a) => {
        assert.deepEqual(await a('status'), inactive);
        await a('begin');
        assert.deepEqual(await a('workspace', { op: 'draft.current', ...scope }), {
          version: 4,
          content: '合成第一稿',
        });
        assert.deepEqual(await a('workspace', { op: 'draft.read', ...scope, source: 3 }), {
          version: 3,
          content: '合成第二稿',
        });
        const ids = await a('workspace', { op: 'proposal.list', ...scope });
        const entries = await Promise.all(
          ids.map((proposalId) => a('workspace', { op: 'proposal.read', ...scope, proposalId })),
        );
        assert.deepEqual(entries.map((entry) => entry.decisions.at(-1).state).sort(), [
          'Applied',
          'Cancelled',
          'Rejected',
        ]);
        if (process.env.NOS_MEDIA_FIXTURES) {
          assert.equal((await a('workspace', { op: 'asset.list', ...scope })).length, 5);
        }
      },
      false,
    );
    console.log(
      'PASS: real WebView2 workspace, two-target approval, separate execution, rejection, cancellation, host force-stop and restart.',
    );
  }
} else {
  await launch('first', async (a, b) => {
    assert.deepEqual(await a('status'), inactive);
    const active = await a('begin');
    assert.equal(active.active, true);
    assert.deepEqual(Object.keys(active).sort(), ['active', 'expiresIn']);
    assert.deepEqual(await b('status'), inactive);
    assert.equal((await b('begin')).active, true);
    assert.equal((await a('renew')).active, true);
    assert.deepEqual(await a('logout'), inactive);
    assert.equal((await b('status')).active, true);
  });

  await launch('second', async (a, b) => {
    assert.deepEqual(await a('status'), inactive);
    assert.deepEqual(await b('status'), inactive);
    assert.equal((await a('begin')).active, true);
  });
  console.log(
    'PASS: two WebView2 windows, renewal, logout isolation, restart, no credential in response, ports closed.',
  );
}
