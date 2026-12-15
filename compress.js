(function (root) {
    'use strict';

    async function animatedPNG(file) {
        const bytes = new DataView(await file.arrayBuffer());
        if (bytes.byteLength < 8 || bytes.getUint32(0) !== 0x89504e47 || bytes.getUint32(4) !== 0x0d0a1a0a) return true;
        for (let offset = 8; offset + 12 <= bytes.byteLength;) {
            const length = bytes.getUint32(offset), type = bytes.getUint32(offset + 4);
            if (length > bytes.byteLength - offset - 12) return true;
            if (type === 0x6163544c) return true; // acTL 必须出现在首个 IDAT 之前。
            if (type === 0x49444154) return false;
            offset += length + 12;
        }
        return true; // 无法确定时保留原文件。
    }

    async function compress(file, settings) {
        const original = reason => ({file, reason});
        if (!settings.enabled) return original('disabled');
        const extension = /\.([a-z0-9]+)$/i.exec(file.name || '')?.[1].toLowerCase();
        const mime = {jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png'}[extension];
        if (!mime || (file.type && file.type !== mime)) return original('unsupported');
        if (file.size < settings.minSize * 1024) return original('small');
        if (file.size > 32 * 1024 * 1024) return original('large');
        if (typeof root.createImageBitmap !== 'function' || typeof root.File !== 'function') return original('unavailable');
        let bitmap, canvas;
        try {
            if (mime === 'image/png' && await animatedPNG(file)) return original('animated');
            bitmap = await root.createImageBitmap(file, {imageOrientation: 'from-image'});
            if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 40000000) return original('large');
            const scale = Math.min(1, settings.maxEdge / Math.max(bitmap.width, bitmap.height));
            canvas = root.document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            const context = canvas.getContext('2d');
            if (!context || typeof canvas.toBlob !== 'function') return original('unavailable');
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = 'high';
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            const blob = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('encode timeout')), 15000);
                try {
                    canvas.toBlob(value => { clearTimeout(timer); resolve(value); }, mime, settings.quality / 100);
                } catch (error) { clearTimeout(timer); reject(error); }
            });
            if (!blob || blob.type !== mime || !blob.size) return original('failed');
            if (blob.size >= file.size) return original('larger');
            return {file: new root.File([blob], file.name, {type: mime, lastModified: file.lastModified}),
                reason: 'compressed', width: canvas.width, height: canvas.height};
        } catch (_) {
            return original('failed');
        } finally {
            if (bitmap) bitmap.close();
            if (canvas) canvas.width = canvas.height = 1;
        }
    }
    root.TyDogeCloudCompress = compress;

    const config = root.document?.getElementById('tdg-compression-config');
    if (!config || !root.jQuery) return;
    let settings;
    try { settings = JSON.parse(config.textContent); } catch (_) { return; }
    if (!settings.enabled) return;
    root.jQuery(function () {
        if (typeof root.Typecho?.uploadFile !== 'function' || root.Typecho.uploadFile.tyDogeCloudCompression) return;
        const list = root.document.getElementById('file-list');
        if (!list) return;
        const status = root.document.createElement('p');
        status.id = 'tdg-compression-status';
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        status.style.cssText = 'font-size:12px;line-height:1.7;color:#68716b;overflow-wrap:anywhere';
        list.before(status);
        const upload = root.Typecho.uploadFile;
        let queue = Promise.resolve();
        const bytes = size => size < 1048576 ? (size / 1024).toFixed(1) + ' KB' : (size / 1048576).toFixed(2) + ' MB';
        const reasons = {unsupported: '动图或其他格式，使用原文件', small: '小于压缩门槛，使用原文件',
            large: '图片过大，跳过浏览器压缩', unavailable: '浏览器不支持压缩，使用原文件',
            animated: '动图或无法识别的 PNG，使用原文件', failed: '压缩未成功，使用原文件',
            larger: '压缩后没有变小，使用原文件', disabled: '使用原文件'};
        root.Typecho.uploadFile = function (file) {
            const context = this;
            queue = queue.then(async function () {
                status.textContent = file.name + '：正在检查并压缩…';
                const result = await compress(file, settings);
                status.textContent = file.name + '：' + (result.reason === 'compressed'
                    ? bytes(file.size) + ' → ' + bytes(result.file.size) + '，减少 ' + Math.round((1 - result.file.size / file.size) * 100) + '%'
                    : reasons[result.reason]) + '；已交给上传队列。';
                // 仍走原上传器的大小、类型校验与上传流程；不直接请求多吉云。
                return upload.call(context, result.file);
            }).catch(function () {
                status.textContent = file.name + '：上传未能启动，请刷新页面后重试。';
            });
            return queue;
        };
        root.Typecho.uploadFile.tyDogeCloudCompression = true;
    });
})(globalThis);
