import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assetProtocolPath,
  isFramableUrl,
  isUncOrDevicePath,
  isVaultFile,
  resolveMediaSrc
} from '../src/lib/assetPaths.js';

const NOTES = 'C:\\Users\\me\\AppData\\Roaming\\com.l12.quicknote\\vault\\notes';
const ASSET = `${NOTES}\\N.assets\\1-a b.png`;
const UNIX_NOTES = '/home/me/.local/share/com.l12.quicknote/vault/notes';
const REDIRECTED_NOTES = '\\\\srv\\profiles\\me\\AppData\\Roaming\\com.l12.quicknote\\vault\\notes';

// What convertFileSrc() makes of a path on Windows.
const assetUrl = (path) => `http://asset.localhost/${encodeURIComponent(path)}`;

// ---- UNC and device paths ------------------------------------------------------

test('UNC and Win32 / NT namespace paths are recognized in any mix of slashes', () => {
  for (const path of [
    '\\\\host\\share\\x.png',
    '//host/share/x.png',
    '\\/host\\share',
    '/\\host/share',
    '\\\\?\\C:\\x.png',
    '\\\\?\\UNC\\host\\share\\x.png',
    '//?/UNC/host/share/x.png',
    '\\\\.\\pipe\\x',
    '\\??\\UNC\\host\\share\\x.png',
    '/??/C:/x.png'
  ]) {
    assert.equal(isUncOrDevicePath(path), true, path);
  }
});

test('drive, rooted and relative paths are not UNC or device paths', () => {
  for (const path of ['C:\\x.png', 'c:/x.png', '/home/me/x.png', '\\x.png', 'N.assets\\x.png', 'a\\\\b', '?\\x', '', null, undefined]) {
    assert.equal(isUncOrDevicePath(path), false, String(path));
  }
});

// ---- inside the vault ----------------------------------------------------------

test('files inside the notes folder count, whatever the slashes or letter case', () => {
  assert.equal(isVaultFile(ASSET, NOTES), true);
  assert.equal(isVaultFile(`${NOTES}\\Work\\Plans\\N.assets\\1-a.pdf`, NOTES), true);
  assert.equal(isVaultFile(ASSET.replace(/\\/g, '/'), NOTES), true);
  assert.equal(isVaultFile(ASSET.toUpperCase(), NOTES), true);
  assert.equal(isVaultFile(ASSET, `${NOTES}\\`), true, 'a trailing separator on the folder is fine');
  assert.equal(isVaultFile(`${UNIX_NOTES}/N.assets/1-a.png`, UNIX_NOTES), true);
});

test('UNC, device and namespace paths are never vault files of a local vault', () => {
  for (const path of [
    '\\\\host\\share\\x.png',
    '//host/share/x.png',
    `\\\\?\\${ASSET}`,
    `//?/${ASSET}`,
    `\\\\.\\${ASSET}`,
    `\\??\\${ASSET}`,
    `\\\\host\\share\\${ASSET.slice(3)}`,
    `\\\\localhost\\C$\\${ASSET.slice(3)}`
  ]) {
    assert.equal(isVaultFile(path, NOTES), false, path);
  }
  assert.equal(isVaultFile(`//${UNIX_NOTES.slice(1)}/N.assets/x.png`, UNIX_NOTES), false);
});

test('paths outside the notes folder, or needing resolution, are refused', () => {
  for (const path of [
    NOTES,
    `${NOTES}\\`,
    `${NOTES}-evil\\x.png`,
    `${NOTES}.\\x.png`,
    `${NOTES} \\x.png`,
    'C:\\Users\\me\\AppData\\Roaming\\com.l12.quicknote\\vault\\settings.json',
    'C:\\Windows\\System32\\drivers\\etc\\hosts',
    `${NOTES}\\..\\settings.json`,
    `${NOTES}\\N.assets\\..\\..\\..\\x.png`,
    `${NOTES}\\.\\N.assets\\x.png`,
    `${NOTES}\\...\\x.png`,
    `${NOTES}\\N.assets\\\\x.png`,
    `${NOTES}\\N.assets\\x.png\\`,
    'N.assets\\x.png',
    `C:${NOTES.slice(2).replace(/^\\/, '')}\\N.assets\\x.png`,
    ` ${ASSET}`,
    '',
    null,
    undefined,
    42
  ]) {
    assert.equal(isVaultFile(path, NOTES), false, String(path));
  }
});

test('without a known notes folder nothing counts', () => {
  assert.equal(isVaultFile(ASSET, null), false);
  assert.equal(isVaultFile(ASSET, ''), false);
  assert.equal(isVaultFile(ASSET, undefined), false);
});

test('a vault on a network share (redirected AppData) keeps its own files, nothing else', () => {
  assert.equal(isVaultFile(`${REDIRECTED_NOTES}\\N.assets\\1-a.png`, REDIRECTED_NOTES), true);
  assert.equal(isVaultFile(`${REDIRECTED_NOTES.replace(/\\/g, '/')}/N.assets/1-a.png`, REDIRECTED_NOTES), true);
  assert.equal(isVaultFile('\\\\evil\\share\\x.png', REDIRECTED_NOTES), false);
  assert.equal(isVaultFile(`\\\\evil${REDIRECTED_NOTES.slice(5)}\\N.assets\\x.png`, REDIRECTED_NOTES), false);
  assert.equal(isVaultFile(`\\\\?\\UNC\\${REDIRECTED_NOTES.slice(2)}\\N.assets\\x.png`, REDIRECTED_NOTES), false);
  assert.equal(isVaultFile(`${REDIRECTED_NOTES.slice(1)}\\N.assets\\x.png`, REDIRECTED_NOTES), false, 'one leading slash is a local path');
});

// ---- asset protocol URLs -------------------------------------------------------

test('asset protocol URLs are decoded to the path they ask for', () => {
  assert.equal(assetProtocolPath(assetUrl(ASSET)), ASSET);
  assert.equal(assetProtocolPath(`https://asset.localhost/${encodeURIComponent(ASSET)}`), ASSET);
  assert.equal(assetProtocolPath(`HTTP://ASSET.LOCALHOST/${encodeURIComponent(ASSET)}`), ASSET);
  assert.equal(assetProtocolPath(`http://asset.localhost.:8080/${encodeURIComponent(ASSET)}?x#y`), ASSET);
  assert.equal(assetProtocolPath(`asset://localhost/${encodeURIComponent('/x/y.png')}`), '/x/y.png');
  assert.equal(assetProtocolPath(`asset://anything/${encodeURIComponent('/x/y.png')}`), '/x/y.png');
  assert.equal(assetProtocolPath('http:asset.localhost/x.png'), 'x.png');
  assert.equal(assetProtocolPath('http://asset.localhost/%E0%A4%A'), '', 'undecodable');
});

test('UNC paths hidden in asset URLs come out as UNC paths', () => {
  const unc = '\\\\host\\share\\x.png';
  assert.equal(assetProtocolPath(assetUrl(unc)), unc);
  // Unencoded backslashes: the URL parser turns them into slashes, as the webview does.
  assert.equal(isUncOrDevicePath(assetProtocolPath('http://asset.localhost/\\\\host\\share\\x.png')), true);
  assert.equal(isUncOrDevicePath(assetProtocolPath('http://asset.localhost///host/share/x.png')), true);
  assert.equal(isVaultFile(assetProtocolPath(assetUrl(unc)), NOTES), false);
});

test('anything else is not an asset protocol URL', () => {
  for (const value of [
    'https://example.com/a.png',
    'http://asset.localhost.evil.com/x',
    'http://notasset.localhost/x',
    'file:///C:/x.png',
    'data:image/png;base64,AAAA',
    ASSET,
    '\\\\host\\share\\x.png',
    '//asset.localhost/x',
    'example.com',
    '',
    null
  ]) {
    assert.equal(assetProtocolPath(value), null, String(value));
  }
});

// ---- what a chip loads ---------------------------------------------------------

test('a chip loads vault files as paths, web / data / blob URLs as they are', () => {
  assert.deepEqual(resolveMediaSrc(ASSET, NOTES), { path: ASSET });
  assert.deepEqual(resolveMediaSrc(`  ${ASSET}  `, NOTES), { path: ASSET });
  assert.deepEqual(resolveMediaSrc(assetUrl(ASSET), NOTES), { path: ASSET }, 'an older block storing its asset URL');
  assert.deepEqual(resolveMediaSrc('https://x.io/a.png', NOTES), { url: 'https://x.io/a.png' });
  assert.deepEqual(resolveMediaSrc('data:image/png;base64,AAAA', NOTES), { url: 'data:image/png;base64,AAAA' });
  assert.deepEqual(resolveMediaSrc('blob:http://tauri.localhost/1234', NOTES), { url: 'blob:http://tauri.localhost/1234' });
});

test('a chip loads nothing for UNC, device, out-of-vault or other local sources', () => {
  for (const src of [
    '\\\\host\\share\\x.png',
    '//host/share/x.png',
    `\\\\?\\${ASSET}`,
    `\\\\.\\${ASSET}`,
    `\\??\\UNC\\host\\share\\x.png`,
    assetUrl('\\\\host\\share\\x.png'),
    `asset://localhost/${encodeURIComponent('\\\\host\\share\\x.png')}`,
    'http://asset.localhost/\\\\host\\share\\x.png',
    `https://asset.localhost/${encodeURIComponent('C:\\Windows\\win.ini')}`,
    '//asset.localhost/x.png',
    'C:\\Users\\me\\Pictures\\cat.png',
    `${NOTES}\\..\\settings.json`,
    'file://host/share/x.png',
    'file:///C:/x.png',
    'mailto:me@example.com',
    'javascript:alert(1)',
    'relative/x.png',
    '',
    null
  ]) {
    assert.equal(resolveMediaSrc(src, NOTES), null, String(src));
  }
  assert.equal(resolveMediaSrc(ASSET, null), null, 'no notes folder yet: no local file');
});

// ---- embeds --------------------------------------------------------------------

test('embeds frame web pages only', () => {
  assert.equal(isFramableUrl('https://example.com/page'), true);
  assert.equal(isFramableUrl('http://example.com'), true);
  for (const url of [
    assetUrl('\\\\host\\share\\x.pdf'),
    'https://asset.localhost/x',
    'asset://localhost/x',
    'file://host/share/x.html',
    'data:text/html,hi',
    'javascript:alert(1)',
    'mailto:me@example.com',
    '\\\\host\\share',
    '',
    null
  ]) {
    assert.equal(isFramableUrl(url), false, String(url));
  }
});
