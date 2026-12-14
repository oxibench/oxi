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

  if (manifest.modules.some((m) => m.name === 'image-avif')) {
    await attempt('PNG to AVIF loads the image-avif module', async () => {
      const canvas = new OffscreenCanvas(32, 24);
      const g = canvas.getContext('2d');
      g.fillStyle = '#36c';
      g.fillRect(0, 0, 32, 24);
      const png = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
      const r = await client.run({ format: 'avif' }, [{ name: 'blue.png', data: png }]).result;
      const out = new Uint8Array(r.outputs[0].data);
      const brand = new TextDecoder().decode(out.subarray(4, 12));
      info.pngToAvif = { module: r.module, size: out.length, brand };
      return r.module === 'image-avif' && brand === 'ftypavif';
    });
  }

  if (manifest.modules.some((m) => m.name === 'image-svg')) {
    await attempt('SVG to PNG loads the image-svg module', async () => {
      const svg = new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#0a0"/></svg>',
      );
      const r = await client.run({ format: 'png' }, [{ name: 'green.svg', data: svg.buffer }]).result;
      const out = new Uint8Array(r.outputs[0].data);
      info.svgToPng = { module: r.module, size: out.length };
      return r.module === 'image-svg' && out[1] === 0x50 && out[2] === 0x4e && out[3] === 0x47;
    });
  }

  if (manifest.fonts && manifest.modules.some((m) => m.name === 'office-pdf')) {
    // A shared client so the font pack is fetched by one worker; chrome-cdp.mjs
    // counts the downloads in the server log.
    info.fontPack = manifest.fonts.file;
    const md = enc.encode('# Report\n\nBody text in **Calibri**, which becomes Carlito.\n').buffer;
    let docx = null;
    await attempt('Markdown to DOCX in the office module, without fonts', async () => {
      const r = await client.run({ format: 'docx' }, [{ name: 'r.md', data: md }]).result;
      docx = r.outputs[0].data;
      info.mdToDocx = { module: r.module, size: docx.byteLength };
      await fetch('/__mark/no-render-done').catch(() => {});
      return r.module === 'office' && r.exit_code === 0;
    });
    await attempt('DOCX to PDF fetches the fonts and shows no false start', async () => {
      const events = [];
      const r = await client.run({ format: 'pdf' }, [{ name: 'r.docx', data: docx.slice(0) }], { onEvent: (e) => events.push(e) }).result;
      const pdf = new Uint8Array(r.outputs[0].data);
      const text = new TextDecoder('latin1').decode(pdf);
      const names = events.map((e) => e.event);
      info.docxToPdf = { module: r.module, size: pdf.length, events: names };
      return (
        r.module === 'office-pdf' && r.exit_code === 0 && text.startsWith('%PDF-') && text.includes('Carlito') &&
        names.filter((n) => n === 'started').length === 1 && !names.includes('error')
      );
    });
    await attempt('a second DOCX to PDF reuses the fonts', async () => {
      const r = await client.run({ format: 'pdf' }, [{ name: 'r.docx', data: docx.slice(0) }]).result;
      return r.exit_code === 0;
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

  if (manifest.modules.some((m) => m.name === 'ml')) {
    // tests/fixtures/mean-matte.onnx (a generated stand-in matting model).
    const matte = () => Uint8Array.from(atob('CAgSC294aS1tbC10ZXN0Oo0BCj8KBWlucHV0EgVtYXR0ZRoFbWF0dGUiClJlZHVjZU1lYW4qCwoEYXhlc0ABoAEHKg8KCGtlZXBkaW1zGAGgAQISBHRlc3RaIQoFaW5wdXQSGAoWCAESEgoCCAEKAggDCgMIwAIKAwjAAmIhCgVtYXR0ZRIYChYIARISCgIIAQoCCAEKAwjAAgoDCMACQgQKABAN'), (c) => c.charCodeAt(0));
    const halfWhite = async () => {
      const canvas = new OffscreenCanvas(8, 4);
      const g = canvas.getContext('2d');
      g.fillStyle = '#000';
      g.fillRect(0, 0, 8, 4);
      g.fillStyle = '#fff';
      g.fillRect(0, 0, 4, 4);
      return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
    };
    const job = { pipeline: 'ml.remove-background:model=test/matte.onnx', format: 'png', allow_experimental: true };
    await attempt('installModel, listModels and an ML run in the ml module', async () => {
      const inst = await client.installModel('test/matte.onnx', matte());
      const list = await client.listModels();
      const r = await client.run(job, [{ name: 'a.png', data: await halfWhite() }]).result;
      info.ml = { inst, list, module: r.module, failures: r.summary.failures };
      const out = new Uint8Array(r.outputs[0]?.data ?? new ArrayBuffer(0));
      return inst.module === 'ml' && inst.valid === null && list.length === 1 && r.module === 'ml' && out[0] === 0x89;
    });
    await attempt('models are installed again after a worker restart', async () => {
      const plain = new OxiClient({ baseUrl: location.origin + '/', sharedCancel: false });
      await plain.installModel('test/matte.onnx', matte().buffer);
      const h = plain.run({ format: 'yaml' }, [{ name: 'f.json', data: buf({ f: 1 }) }]);
      h.cancel(); // restarts the worker
      await h.result.catch(() => {});
      const list = await plain.listModels();
      const r = await plain.run(job, [{ name: 'a.png', data: await halfWhite() }]).result;
      plain.terminate();
      info.mlRestart = { list, exit: r.exit_code, failures: r.summary.failures };
      return list.length === 1 && r.exit_code === 0;
    });
  }

  client.terminate();
  return { checks, info };
})();
