import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_EXTENSIONS,
  MAX_ASSET_BYTES,
  VIDEO_EXTENSIONS,
  classifyFile,
  classifyUrl,
  dropEffectFor,
  firstUri,
  getYouTubeId,
  isDroppableTransfer,
  resolveTransfer,
  shouldGuardDrop,
  urlBlockContent
} from '../src/lib/contentConvert.js';

// ---- YouTube ids ------------------------------------------------------------

test('getYouTubeId reads watch, youtu.be, shorts and embed links', () => {
  assert.equal(getYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(getYouTubeId('https://www.youtube.com/watch?feature=share&v=dQw4w9WgXcQ&t=5s'), 'dQw4w9WgXcQ');
  assert.equal(getYouTubeId('https://youtu.be/dQw4w9WgXcQ?t=42'), 'dQw4w9WgXcQ');
  assert.equal(getYouTubeId('https://www.youtube.com/shorts/abc_DEF-123'), 'abc_DEF-123');
  assert.equal(getYouTubeId('  https://www.youtube.com/embed/dQw4w9WgXcQ  '), 'dQw4w9WgXcQ');
});

test('getYouTubeId is null for other links and empty values', () => {
  assert.equal(getYouTubeId('https://www.youtube.com/'), null);
  assert.equal(getYouTubeId('https://www.youtube.com/playlist?list=PL123'), null);
  assert.equal(getYouTubeId('https://example.com/video.mp4'), null);
  assert.equal(getYouTubeId(''), null);
  assert.equal(getYouTubeId(null), null);
});

// ---- classifyUrl ------------------------------------------------------------

test('YouTube links become video blocks holding the raw URL', () => {
  for (const url of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/embed/dQw4w9WgXcQ',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=10'
  ]) {
    assert.deepEqual(classifyUrl(url), { type: 'video', value: url }, url);
  }
});

test('the input is trimmed and the value is the trimmed URL', () => {
  assert.deepEqual(
    classifyUrl('  https://youtu.be/dQw4w9WgXcQ\n'),
    { type: 'video', value: 'https://youtu.be/dQw4w9WgXcQ' }
  );
  assert.deepEqual(classifyUrl('\thttps://example.com/about \r\n'), { type: 'link', value: 'https://example.com/about' });
});

test('image URLs become image blocks, whatever the case, query or hash', () => {
  for (const ext of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']) {
    const url = `https://example.com/pics/photo.${ext}`;
    assert.deepEqual(classifyUrl(url), { type: 'image', value: url }, ext);
  }
  assert.equal(classifyUrl('https://example.com/Photo.JPG').type, 'image');
  assert.equal(classifyUrl('https://cdn.example.com/a/b.png?w=300&h=200').type, 'image');
  assert.equal(classifyUrl('https://example.com/b.webp#section').type, 'image');
  assert.equal(classifyUrl('HTTPS://EXAMPLE.COM/B.GIF?X=1').type, 'image');
  // Same renderable list as pasted files.
  assert.equal(classifyUrl('https://example.com/favicon.ico').type, 'image');
  assert.equal(classifyUrl('https://example.com/scan.tiff').type, 'link');
  assert.equal(classifyUrl('https://example.com/movie.mkv').type, 'link');
});

test('video file URLs become video blocks', () => {
  for (const ext of ['mp4', 'webm', 'mov', 'm4v', 'ogv']) {
    const url = `https://example.com/clips/clip.${ext}`;
    assert.deepEqual(classifyUrl(url), { type: 'video', value: url }, ext);
  }
  assert.equal(classifyUrl('https://example.com/clip.MP4?token=abc').type, 'video');
});

test('PDF URLs become doc blocks', () => {
  assert.deepEqual(classifyUrl('https://example.com/paper.pdf'), { type: 'doc', value: 'https://example.com/paper.pdf' });
  assert.equal(classifyUrl('https://example.com/files/Report.PDF?download=1#page=2').type, 'doc');
});

test('any other http(s) page becomes a link block', () => {
  for (const url of [
    'https://example.com',
    'http://example.com/',
    'https://example.com/about',
    'https://example.com/index.html',
    'https://example.com/archive.zip',
    'https://example.com/photo.png/view',
    'https://example.com/?next=https://other.example/x.png',
    'http://localhost:1420/notes'
  ]) {
    assert.deepEqual(classifyUrl(url), { type: 'link', value: url }, url);
  }
});

test('text with spaces, non-http schemes and bare hosts are not URLs', () => {
  for (const text of [
    'see https://example.com',
    'https://example.com and more',
    'https://example.com/a b.png',
    'ftp://example.com/file.png',
    'file:///C:/Users/me/photo.png',
    'mailto:someone@example.com',
    'javascript:alert(1)',
    'example.com',
    'www.example.com/page',
    'https://',
    'https://[::1',
    'http:example.com',
    '',
    '   ',
    null,
    undefined
  ]) {
    assert.equal(classifyUrl(text), null, String(text));
  }
});

test('several URLs are not one URL', () => {
  assert.equal(classifyUrl('https://a.example https://b.example'), null);
  assert.equal(classifyUrl('https://a.example\nhttps://b.example'), null);
  assert.equal(classifyUrl('https://a.examplehttps://b.example'), null);
  assert.equal(classifyUrl('https://a.example/,https://b.example/x.png'), null);
});

// ---- classifyFile -----------------------------------------------------------

test('classifyFile maps common MIME types to block types', () => {
  assert.equal(classifyFile({ type: 'image/png', name: 'image.png' }), 'image');
  assert.equal(classifyFile({ type: 'image/jpeg', name: 'photo.jpg' }), 'image');
  assert.equal(classifyFile({ type: 'image/svg+xml', name: 'logo.svg' }), 'image');
  assert.equal(classifyFile({ type: 'video/mp4', name: 'clip.mp4' }), 'video');
  assert.equal(classifyFile({ type: 'video/webm', name: 'clip.webm' }), 'video');
  assert.equal(classifyFile({ type: 'video/quicktime', name: 'clip.mov' }), 'video');
  assert.equal(classifyFile({ type: 'application/pdf', name: 'paper.pdf' }), 'doc');
  assert.equal(classifyFile({ type: 'application/msword', name: 'old.doc' }), 'doc');
  assert.equal(
    classifyFile({ type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: 'new.docx' }),
    'doc'
  );
  assert.equal(classifyFile({ type: 'application/vnd.oasis.opendocument.text', name: 'essay.odt' }), 'doc');
  assert.equal(classifyFile({ type: 'application/rtf', name: 'letter.rtf' }), 'doc');
  assert.equal(classifyFile({ type: 'text/rtf', name: 'letter.rtf' }), 'doc');
});

test('classifyFile falls back to the extension when the MIME type is missing or generic', () => {
  assert.equal(classifyFile({ type: '', name: 'Photo.JPG' }), 'image');
  assert.equal(classifyFile({ type: '', name: 'shot.avif' }), 'image');
  assert.equal(classifyFile({ type: 'application/octet-stream', name: 'clip.MOV' }), 'video');
  assert.equal(classifyFile({ type: '', name: 'clip.m4v' }), 'video');
  assert.equal(classifyFile({ type: '', name: 'formula.odf' }), 'doc');
  assert.equal(classifyFile({ type: '', name: 'notes.DOCX' }), 'doc');
  assert.equal(classifyFile({ type: 'application/octet-stream', name: 'scan.pdf' }), 'doc');
  assert.equal(classifyFile({ name: 'essay.odt' }), 'doc');
});

test('everything else is attached as a file', () => {
  assert.equal(classifyFile({ type: 'application/zip', name: 'archive.zip' }), 'file');
  assert.equal(classifyFile({ type: 'text/plain', name: 'notes.txt' }), 'file');
  assert.equal(classifyFile({ type: 'audio/mpeg', name: 'song.mp3' }), 'file');
  assert.equal(classifyFile({ type: 'application/x-msdownload', name: 'setup.exe' }), 'file');
  assert.equal(classifyFile({ type: '', name: 'archive.tar.gz' }), 'file');
  assert.equal(classifyFile({ type: '', name: 'README' }), 'file');
  assert.equal(classifyFile({}), 'file');
  assert.equal(classifyFile(null), 'file');
});

test('a clipboard screenshot (image.png, image/png) is an image', () => {
  assert.equal(classifyFile({ type: 'image/png', name: 'image.png' }), 'image');
});

test('only media the webview renders become image / video; TIFF, HEIC, AVI, MKV are files', () => {
  assert.equal(classifyFile({ type: 'image/tiff', name: 'scan.tiff' }), 'file');
  assert.equal(classifyFile({ type: 'image/tiff', name: 'scan.TIF' }), 'file');
  assert.equal(classifyFile({ type: 'image/heic', name: 'IMG_0001.HEIC' }), 'file');
  assert.equal(classifyFile({ type: 'image/heif', name: 'IMG_0002.heif' }), 'file');
  assert.equal(classifyFile({ type: 'image/x-adobe-dng', name: 'raw.dng' }), 'file');
  assert.equal(classifyFile({ type: 'video/x-msvideo', name: 'clip.avi' }), 'file');
  assert.equal(classifyFile({ type: 'video/x-matroska', name: 'movie.mkv' }), 'file');
  assert.equal(classifyFile({ type: '', name: 'movie.MKV' }), 'file');
  assert.equal(classifyFile({ type: 'image/x-icon', name: 'favicon.ico' }), 'image');
});

test('without an extension the MIME type decides, for renderable media only', () => {
  for (const type of [
    'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml',
    'image/bmp', 'image/avif', 'image/x-icon', 'image/vnd.microsoft.icon', 'IMAGE/PNG'
  ]) {
    assert.equal(classifyFile({ type, name: 'image' }), 'image', type);
  }
  assert.equal(classifyFile({ type: 'image/png', name: '' }), 'image');
  assert.equal(classifyFile({ type: 'image/png' }), 'image');
  for (const type of ['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']) {
    assert.equal(classifyFile({ type, name: 'recording' }), 'video', type);
  }
  assert.equal(classifyFile({ type: 'image/tiff', name: 'scan' }), 'file');
  assert.equal(classifyFile({ type: 'image/heic' }), 'file');
  assert.equal(classifyFile({ type: 'video/x-matroska', name: 'movie' }), 'file');
  assert.equal(classifyFile({ type: 'application/pdf', name: 'paper' }), 'doc');
  // A dotted suffix without letters is not an extension.
  assert.equal(classifyFile({ type: 'image/png', name: 'Screen Shot at 10.30.45' }), 'image');
});

test('the extension decides when there is one', () => {
  assert.equal(classifyFile({ type: 'image/png', name: 'export.pdf' }), 'doc');
  assert.equal(classifyFile({ type: 'video/mp4', name: 'clip.png' }), 'image');
  assert.equal(classifyFile({ type: 'image/png', name: 'photo.tiff' }), 'file');
  assert.equal(classifyFile({ type: 'image/png', name: 'notes.txt' }), 'file');
});

test('the renderable media lists', () => {
  assert.deepEqual([...IMAGE_EXTENSIONS], ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico']);
  assert.deepEqual([...VIDEO_EXTENSIONS], ['mp4', 'webm', 'mov', 'm4v', 'ogv']);
});

test('MAX_ASSET_BYTES is 100 MB', () => {
  assert.equal(MAX_ASSET_BYTES, 100 * 1024 * 1024);
});

// ---- URL block content --------------------------------------------------------

test('link, embed, video and image URL blocks store the raw URL', () => {
  const url = 'https://example.com/a/photo.png?w=1';
  for (const type of ['link', 'embed', 'video', 'image']) {
    assert.equal(urlBlockContent(type, url), url, type);
  }
});

test('doc URL blocks store { src, title } with the last path segment as the title', () => {
  assert.deepEqual(
    JSON.parse(urlBlockContent('doc', 'https://example.com/files/paper.pdf?download=1')),
    { src: 'https://example.com/files/paper.pdf?download=1', title: 'paper.pdf' }
  );
  assert.deepEqual(
    JSON.parse(urlBlockContent('doc', 'https://example.com/My%20Report.pdf')),
    { src: 'https://example.com/My%20Report.pdf', title: 'My Report.pdf' }
  );
  // Undecodable escapes keep the raw segment; no segment falls back to the host.
  assert.equal(JSON.parse(urlBlockContent('doc', 'https://example.com/bad%E0%A4.pdf')).title, 'bad%E0%A4.pdf');
  assert.equal(JSON.parse(urlBlockContent('doc', 'https://example.com/')).title, 'example.com');
});

// ---- text/uri-list ------------------------------------------------------------

test('firstUri returns the first URI of a text/uri-list, skipping comments', () => {
  assert.equal(firstUri('https://example.com/a'), 'https://example.com/a');
  assert.equal(firstUri('# a comment\r\nhttps://example.com/a\r\nhttps://example.com/b\r\n'), 'https://example.com/a');
  assert.equal(firstUri('\n  https://example.com/a  \n'), 'https://example.com/a');
  assert.equal(firstUri('# only a comment'), '');
  assert.equal(firstUri(''), '');
  assert.equal(firstUri(undefined), '');
});

// ---- Paste / drop decision ------------------------------------------------------

const png = { type: 'image/png', name: 'image.png' };
const pdf = { type: 'application/pdf', name: 'paper.pdf' };

test('Ctrl+Shift+V always pastes plain text, never files or blocks', () => {
  assert.deepEqual(
    resolveTransfer({ text: 'https://youtu.be/dQw4w9WgXcQ', plainOnly: true }),
    { kind: 'text', text: 'https://youtu.be/dQw4w9WgXcQ' }
  );
  assert.deepEqual(resolveTransfer({ files: [png], text: 'caption', hasHtml: true, plainOnly: true }), { kind: 'text', text: 'caption' });
  assert.equal(resolveTransfer({ files: [png], plainOnly: true }), null);
  assert.deepEqual(resolveTransfer({ text: 'a\r\nb\rc', plainOnly: true }), { kind: 'text', text: 'a\nb\nc' });
});

test('files are attached (a screenshot, a copied image, files from the file manager)', () => {
  assert.deepEqual(resolveTransfer({ files: [png] }), { kind: 'files' });
  assert.deepEqual(resolveTransfer({ files: [png, pdf] }), { kind: 'files' });
  // A browser's "Copy image": the picture, <img> markup and its URL as text.
  assert.deepEqual(
    resolveTransfer({ files: [png], hasHtml: true, text: 'https://example.com/cat.png' }),
    { kind: 'files' }
  );
  // Not only images, so not an Office snapshot.
  assert.deepEqual(resolveTransfer({ files: [pdf], hasHtml: true, text: 'paper' }), { kind: 'files' });
  // Text without HTML next to a file (a file manager's name) keeps the file.
  assert.deepEqual(resolveTransfer({ files: [png], text: 'image.png' }), { kind: 'files' });
});

test('files still attach with conversion turned off (they have no text form)', () => {
  assert.deepEqual(resolveTransfer({ files: [png], autoConvert: false }), { kind: 'files' });
});

test('Office text with a picture of it on the clipboard pastes as text', () => {
  assert.deepEqual(
    resolveTransfer({ files: [png], hasHtml: true, text: 'Q1\t120\r\nQ2\t140\r\n' }),
    { kind: 'text', text: 'Q1\t120\nQ2\t140\n' }
  );
});

test('a recognised URL becomes a block when conversion is on', () => {
  assert.deepEqual(
    resolveTransfer({ text: 'https://youtu.be/dQw4w9WgXcQ' }),
    { kind: 'block', type: 'video', content: 'https://youtu.be/dQw4w9WgXcQ' }
  );
  assert.deepEqual(
    resolveTransfer({ text: ' https://example.com/about \n' }),
    { kind: 'block', type: 'link', content: 'https://example.com/about' }
  );
  const doc = resolveTransfer({ text: 'https://example.com/paper.pdf' });
  assert.equal(doc.kind, 'block');
  assert.equal(doc.type, 'doc');
  assert.deepEqual(JSON.parse(doc.content), { src: 'https://example.com/paper.pdf', title: 'paper.pdf' });
});

test('a URL pastes as plain text when conversion is off', () => {
  assert.deepEqual(
    resolveTransfer({ text: 'https://youtu.be/dQw4w9WgXcQ', autoConvert: false }),
    { kind: 'text', text: 'https://youtu.be/dQw4w9WgXcQ' }
  );
  assert.deepEqual(
    resolveTransfer({ uriList: 'https://example.com/a.png', autoConvert: false }),
    { kind: 'text', text: 'https://example.com/a.png' }
  );
});

test('text/uri-list is used before text/plain', () => {
  assert.deepEqual(
    resolveTransfer({ uriList: '# dragged\r\nhttps://example.com/cat.png', text: 'A cat' }),
    { kind: 'block', type: 'image', content: 'https://example.com/cat.png' }
  );
  // A uri-list that is not an http(s) URL falls back to the text.
  assert.deepEqual(
    resolveTransfer({ uriList: 'file:///C:/cat.png', text: 'https://youtu.be/dQw4w9WgXcQ' }),
    { kind: 'block', type: 'video', content: 'https://youtu.be/dQw4w9WgXcQ' }
  );
  assert.deepEqual(resolveTransfer({ uriList: 'file:///C:/cat.png', text: 'cat' }), { kind: 'text', text: 'cat' });
});

test('anything else is plain text, and nothing usable is null', () => {
  assert.deepEqual(resolveTransfer({ text: 'Note: remember milk', hasHtml: true }), { kind: 'text', text: 'Note: remember milk' });
  assert.deepEqual(resolveTransfer({ text: ':' }), { kind: 'text', text: ':' });
  assert.deepEqual(resolveTransfer({ text: 'see https://example.com' }), { kind: 'text', text: 'see https://example.com' });
  assert.deepEqual(resolveTransfer({ text: 'one\r\ntwo' }), { kind: 'text', text: 'one\ntwo' });
  assert.equal(resolveTransfer({ text: '' }), null);
  assert.equal(resolveTransfer({ hasHtml: true }), null);
  assert.equal(resolveTransfer({}), null);
  assert.equal(resolveTransfer(), null);
});

// ---- Drags ------------------------------------------------------------------

test('isDroppableTransfer: files, links and text can be dropped', () => {
  assert.equal(isDroppableTransfer(['Files']), true);
  assert.equal(isDroppableTransfer(['text/uri-list', 'text/html']), true);
  assert.equal(isDroppableTransfer(['text/html', 'text/plain']), true);
  assert.equal(isDroppableTransfer(['text/html']), false);
  assert.equal(isDroppableTransfer(['application/x-custom']), false);
  assert.equal(isDroppableTransfer([]), false);
  assert.equal(isDroppableTransfer(undefined), false);
  // DataTransfer.types can be a DOMStringList-like object.
  assert.equal(isDroppableTransfer({ length: 1, 0: 'Files', [Symbol.iterator]: Array.prototype[Symbol.iterator] }), true);
});

test('dropEffectFor copies when allowed, else links, and never moves', () => {
  for (const allowed of ['all', 'uninitialized', 'copy', 'copyLink', 'copyMove', undefined, '']) {
    assert.equal(dropEffectFor(allowed), 'copy', String(allowed));
  }
  assert.equal(dropEffectFor('link'), 'link');
  assert.equal(dropEffectFor('linkMove'), 'link');
  assert.equal(dropEffectFor('move'), 'none');
  assert.equal(dropEffectFor('none'), 'none');
});

test('shouldGuardDrop: outside the editor, drops never reach the page default', () => {
  // The editor handles its own drops.
  assert.equal(shouldGuardDrop({ inEditor: true, inTextField: false, hasFiles: true }), false);
  assert.equal(shouldGuardDrop({ inEditor: true, inTextField: false, hasFiles: false }), false);
  // Files anywhere else would navigate the webview to the file.
  assert.equal(shouldGuardDrop({ inEditor: false, inTextField: false, hasFiles: true }), true);
  assert.equal(shouldGuardDrop({ inEditor: false, inTextField: true, hasFiles: true }), true);
  // A link dropped on the menu / settings would navigate to it.
  assert.equal(shouldGuardDrop({ inEditor: false, inTextField: false, hasFiles: false }), true);
  // Text or a link dropped into a text field (block editor, rename, settings) is typed in.
  assert.equal(shouldGuardDrop({ inEditor: false, inTextField: true, hasFiles: false }), false);
});
