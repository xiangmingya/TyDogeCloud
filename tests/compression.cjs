// 使用实际压缩脚本和浏览器 API 替身，检查边界与上传串行顺序；真实编码见 compression.html。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'compress.js'), 'utf8');
const settings = {enabled: true, maxEdge: 2048, quality: 82, minSize: 0};

function environment(overrides = {}, install = false) {
    const calls = {decoded: 0, closed: 0, draws: [], encoded: [], uploads: []};
    const status = {style: {}, setAttribute() {}};
    const canvas = {width: 0, height: 0,
        getContext() { return {drawImage(...args) { calls.draws.push(args.slice(1)); }}; },
        toBlob(callback, type, quality) {
            calls.encoded.push([this.width, this.height, type, quality]);
            callback(new Blob([new Uint8Array(100)], {type}));
        }};
    const context = {Blob, File, DataView, Promise, setTimeout, clearTimeout,
        createImageBitmap: async () => { calls.decoded++; return {width: 4000, height: 2000, close() { calls.closed++; }}; },
        document: {
            getElementById(id) {
                if (!install) return null;
                if (id === 'tdg-compression-config') return {textContent: JSON.stringify(settings)};
                if (id === 'file-list') return {before() {}};
                return null;
            },
            createElement(tag) { return tag === 'canvas' ? canvas : status; }
        },
        jQuery: callback => callback(),
        Typecho: {uploadFile(file) { calls.uploads.push(file); }},
        ...overrides};
    vm.runInNewContext(source, context);
    return {context, canvas, calls, status, compress: context.TyDogeCloudCompress};
}
function file(name = 'photo.jpg', type = 'image/jpeg', size = 2000) {
    return new File([new Uint8Array(size)], name, {type, lastModified: 123456});
}
function png(animated, textContainsMarker = false) {
    const chunk = (type, size) => {
        const out = Buffer.alloc(12 + size);
        out.writeUInt32BE(size); out.write(type, 4, 'ascii');
        if (textContainsMarker && type === 'tEXt') out.write('acTL', 8, 'ascii');
        return out;
    };
    return new File([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', 13),
        chunk(animated ? 'acTL' : 'tEXt', 8), chunk('IDAT', 2000)], 'alpha.png', {type: 'image/png'});
}
(async () => {
    let env = environment(), input = file();
    let result = await env.compress(input, settings);
    assert.equal(result.reason, 'compressed');
    assert.notEqual(result.file, input);
    assert.equal(result.file.name, input.name);
    assert.equal(result.file.type, 'image/jpeg');
    assert.equal(result.file.lastModified, input.lastModified);
    assert.deepEqual(env.calls.encoded[0], [2048, 1024, 'image/jpeg', .82]);
    assert.equal(env.calls.closed, 1);
    assert.equal(env.canvas.width, 1);

    env = environment(); input = png(false, true);
    result = await env.compress(input, settings);
    assert.equal(result.reason, 'compressed', '正文中的 acTL 文本不能误判为动图');
    assert.equal(result.file.type, 'image/png', '透明 PNG 不能转为 JPEG');
    for (const original of [png(true), file('a.gif', 'image/gif'), file('a.webp', 'image/webp'), file('a.svg', 'image/svg+xml'), file('a.jpg', 'image/png')]) {
        const count = env.calls.decoded;
        assert.equal((await env.compress(original, settings)).file, original);
        assert.equal(env.calls.decoded, count, '不应解码动图或不支持的格式');
    }
    input = file();
    assert.equal((await env.compress(input, {...settings, enabled: false})).file, input);
    assert.equal((await env.compress(input, {...settings, minSize: 200})).reason, 'small');
    env = environment({createImageBitmap: undefined});
    assert.equal((await env.compress(input, settings)).reason, 'unavailable');
    env = environment({createImageBitmap: async () => { throw new Error('bad image'); }});
    assert.equal((await env.compress(input, settings)).file, input);

    env = environment();
    env.canvas.toBlob = callback => callback(new Blob([new Uint8Array(3000)], {type: 'image/jpeg'}));
    assert.equal((await env.compress(input, settings)).reason, 'larger');
    env.canvas.toBlob = callback => callback(new Blob([new Uint8Array(100)], {type: 'image/png'}));
    assert.equal((await env.compress(input, settings)).file, input, '编码器格式回退时不能冒充 JPG');
    env.canvas.toBlob = callback => callback(null);
    assert.equal((await env.compress(input, settings)).file, input);
    env.canvas.toBlob = () => { throw new Error('encoding failure'); };
    assert.equal((await env.compress(input, settings)).file, input);

    let concurrent = 0, maximum = 0;
    env = environment({createImageBitmap: async () => {
        concurrent++; maximum = Math.max(maximum, concurrent);
        await new Promise(resolve => setTimeout(resolve, 5));
        concurrent--;
        return {width: 1000, height: 500, close() {}};
    }}, true);
    await Promise.all([env.context.Typecho.uploadFile(file('first.jpg')), env.context.Typecho.uploadFile(file('second.jpg'))]);
    assert.equal(maximum, 1, '多图编码应串行，避免同时占用大量内存');
    assert.deepEqual(env.calls.uploads.map(item => item.name), ['first.jpg', 'second.jpg']);
    assert.match(env.status.textContent, /second.jpg.*减少/);
    assert.ok(env.calls.uploads.every(item => item.size === 100));
    console.log('检查通过：尺寸、质量、同格式与文件名、动图保护、异常回退、体积比较和多图串行接入。');
})().catch(error => { console.error(error); process.exitCode = 1; });
