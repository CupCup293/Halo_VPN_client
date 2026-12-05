// Read the publisher's release ref through Git's normal HTTPS discovery endpoint.
// Only immutable SHA-1 revisions are handed to the checksum and binary downloads.
const LIMIT = 2 * 1024 * 1024;
const SERVICE = '# service=git-upload-pack\n';
const RELEASE = /^([a-f0-9]{40}) refs\/heads\/release(?:\n|\0[^\n]*\n?)?$/;

async function releaseRevision(response, signal) {
  const type = response.headers.get('content-type')?.split(';')[0].trim();
  if (type !== 'application/x-git-upload-pack-advertisement' || !response.body ||
      Number(response.headers.get('content-length')) > LIMIT) {
    response.body?.cancel().catch(() => {});
    throw new Error('Неверный ответ о версии геобаз');
  }

  const parts = [];
  let size = 0;
  const reader = response.body.getReader();
  const abort = () => reader.cancel(signal.reason).catch(() => {});
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > LIMIT) throw new Error('Слишком большой ответ о версии геобаз');
      parts.push(Buffer.from(value));
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  const data = Buffer.concat(parts, size);
  let revision, records = false, ended = false;
  for (let offset = 0; offset < data.length;) {
    const header = data.toString('latin1', offset, offset + 4);
    if (!/^[a-f0-9]{4}$/i.test(header)) throw new Error('Неверный пакет Git');
    const length = Number.parseInt(header, 16);
    if (!length) {
      offset += 4;
      if (!records) {
        if (offset !== Buffer.byteLength(SERVICE) + 8) throw new Error('Неверный заголовок Git');
        records = true; continue;
      }
      ended = offset === data.length;
      break;
    }
    if (length < 4 || offset + length > data.length) throw new Error('Неполный пакет Git');
    const payload = data.toString('latin1', offset + 4, offset + length);
    if (!records && (offset || payload !== SERVICE)) throw new Error('Неверный заголовок Git');
    if (records) {
      const sha = RELEASE.exec(payload)?.[1];
      if (sha) {
        if (revision || /^0+$/.test(sha)) throw new Error('Неоднозначная версия геобаз');
        revision = sha;
      }
    }
    offset += length;
  }
  if (!ended || !revision) throw new Error('Git не вернул ветку release');
  return revision;
}

module.exports = { releaseRevision };
