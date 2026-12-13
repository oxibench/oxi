// Evaluated in the demo page by chrome-cdp.mjs. Uses a real module Web Worker.
(async () => {
  const { OxiClient } = await import('/js/index.js');
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const buf = (obj) => enc.encode(JSON.stringify(obj)).buffer;
  const checks = {};
  const info = {};
  const attempt = async (name, f) => {
    try {
      checks[name] = Boolean(await f());
    } catch (e) {
      info[name + ' error'] = e && e.code ? `${e.code}: ${e.message}` : String(e);
      checks[name] = false;
    }
  };

  const manifest = await (await fetch('/manifest.json')).json();
  const client = new OxiClient({ baseUrl: location.origin + '/' });
  info.crossOriginIsolated = crossOriginIsolated;
  checks['page is cross-origin isolated (COOP/COEP)'] = crossOriginIsolated === true;
  checks['client uses the SharedArrayBuffer cancel flag'] = client.sharedCancel === true;

  await attempt('init lists the built modules', async () => {
    const r = await client.init();
    info.modules = r.modules;
    info.opfs = r.opfs;
    return r.modules.includes('core');
  });

  await attempt('probe transfers the buffer and returns it', async () => {
    const b = buf({ a: [1, 2] });
    const n = b.byteLength;
    const r = await client.probe({ name: 'a.json', data: b });
    return b.byteLength === 0 && r.data.byteLength === n && r.report.format === 'json' && r.module === 'core';
  });

  await attempt('run in a real Web Worker: input detached, events before result, YAML out', async () => {
    const input = buf({ people: [{ name: 'ada' }] });
    const order = [];
    const h = client.run({ format: 'yaml' }, [{ name: 'p.json', data: input }], { onEvent: (e) => order.push(e.event) });
    const detached = input.byteLength === 0;
    const r = await h.result;
    order.push('result');
    info.runOrder = order;
    return detached && r.module === 'core' && /name: ada/.test(dec.decode(r.outputs[0].data)) && order.join() === 'started,output,finished,result';
  });

  await attempt('outputs to the Origin Private File System', async () => {
    const r = await client.run({ format: 'yaml' }, [{ name: 'b.json', data: buf({ b: 1 }) }], { outputs: { opfs: 'oxi-test' } }).result;
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('oxi-test');
    const text = await (await (await dir.getFileHandle('b.yaml')).getFile()).text();
    info.opfsPath = r.outputs[0].opfs_path;
    await root.removeEntry('oxi-test', { recursive: true });
    return r.outputs[0].opfs_path === 'oxi-test/b.yaml' && r.outputs[0].data === undefined && text.includes('b: 1');
  });

  await attempt('shared-flag cancel of a queued run', async () => {
    const first = client.run({ format: 'yaml' }, [{ name: 'c.json', data: buf({ c: 1 }) }]);
    const second = client.run({ format: 'yaml' }, [{ name: 'd.json', data: buf({ d: 1 }) }]);
    second.cancel();
    await first.result;
    try {
      await second.result;
      return false;
    } catch (e) {
      return e.code === 'E-CANCELLED' && e.exit_code === 130;
    }
  });

  await attempt('errors arrive as OxiWasmError objects', async () => {
    try {
      await client.run({ pipeline: 'no-such-tool' }, [{ name: 'e.json', data: buf({}) }]).result;
      return false;
    } catch (e) {
      return e.name === 'OxiWasmError' && e.code === 'E-TOOL-UNKNOWN' && e.exit_code === 2;
    }
  });

  if (manifest.modules.some((m) => m.name === 'image')) {
    await attempt('PNG to JPEG loads the image module on first use', async () => {
      const canvas = new OffscreenCanvas(64, 48);
      const g = canvas.getContext('2d');
      g.fillStyle = '#c33';
      g.fillRect(0, 0, 64, 48);
      const png = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
      const r = await client.run({ format: 'jpeg' }, [{ name: 'red.png', data: png }]).result;
      const out = new Uint8Array(r.outputs[0].data);
      info.pngToJpeg = { module: r.module, size: out.length, exit: r.exit_code, failures: r.summary.failures };
      return r.module === 'image' && out[0] === 0xff && out[1] === 0xd8;
    });
  }

  await attempt('terminate-and-restart cancel when not using the shared flag', async () => {
    const plain = new OxiClient({ baseUrl: location.origin + '/', sharedCancel: false });
    await plain.init();
    const h = plain.run({ format: 'yaml' }, [{ name: 'f.json', data: buf({ f: 1 }) }]);
    h.cancel();
    let code = null;
    try {
      await h.result;
    } catch (e) {
      code = e.code;
    }
    const again = await plain.run({ format: 'yaml' }, [{ name: 'g.json', data: buf({ g: 1 }) }]).result;
    plain.terminate();
    return code === 'E-CANCELLED' && again.exit_code === 0;
  });

  client.terminate();
  return { checks, info };
})();
