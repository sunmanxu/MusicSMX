// 编译 Windows SMTC 桥接 helper（C# / .NET Framework，Windows 自带 csc）
// 用法：node scripts/build-smtc.js
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'build', 'smtc');
const outDir = path.join(srcDir, 'out');
const csFile = path.join(srcDir, 'MusicSMX.SMTC.cs');

// 非 Windows 平台没有 csc / WinRT，直接跳过（安卓版等构建不受影响）
if (process.platform !== 'win32') {
  console.log('[smtc] 非 Windows 平台，跳过 SMTC 助手编译');
  process.exit(0);
}

if (!fs.existsSync(csFile)) {
  console.error('缺少源文件:', csFile);
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

// 1) 定位 Windows 自带 csc 和 WinRT 元数据
function firstExisting(list) {
  for (const p of list) if (fs.existsSync(p)) return p;
  return null;
}
const csc = firstExisting([
  'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
  'C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'
]);
if (!csc) {
  console.error('找不到 csc.exe（Windows 自带 .NET Framework 编译器）');
  process.exit(1);
}
const fwDir = path.dirname(csc);
const winMeta = 'C:\\Windows\\System32\\WinMetadata';
const refs = [
  path.join(winMeta, 'Windows.Foundation.winmd'),
  path.join(winMeta, 'Windows.Media.winmd'),
  path.join(winMeta, 'Windows.Storage.winmd'),
  path.join(winMeta, 'Windows.Storage.Streams.winmd'),
  path.join(fwDir, 'System.Runtime.dll'),
  path.join(fwDir, 'System.Runtime.WindowsRuntime.dll'),
  path.join(fwDir, 'System.Runtime.InteropServices.WindowsRuntime.dll'),
  path.join(fwDir, 'System.Web.Extensions.dll')
].filter((p) => fs.existsSync(p));

const exePath = path.join(outDir, 'MusicSMX.SMTC.exe');
const args = ['/nologo', '/target:exe', '/platform:anycpu', '/optimize+', '/out:' + exePath];
for (const r of refs) args.push('/r:' + r);
args.push(csFile);

console.log('[smtc] compiling with', csc);
const out = execFileSync(csc, args, { encoding: 'utf8' });
if (out.trim()) console.log(out.trim());
if (!fs.existsSync(exePath)) {
  console.error('[smtc] 编译失败');
  process.exit(1);
}
console.log('[smtc] ok ->', exePath, fs.statSync(exePath).size, 'bytes');
