// 在 `npx cap add android` / `cap sync` 之后修补生成的 Android 工程（本地构建与 GitHub Actions 共用）
// 1) 声明定时提醒所需权限（SCHEDULE_EXACT_ALARM 让每日提醒尽量准时；系统未授权时 Capacitor 会自动退化为非精确闹钟）
// 2) 同步 package.json 的版本号与递增 versionCode
import fs from 'fs';

const manifestPath = 'android/app/src/main/AndroidManifest.xml';
let m = fs.readFileSync(manifestPath, 'utf8');
const extraPerms = [
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.VIBRATE'
];
for (const perm of extraPerms) {
  if (!m.includes(perm)) {
    const line = '    <uses-permission android:name="' + perm + '" />\n';
    m = m.replace('</manifest>', line + '</manifest>');
    console.log('[patch-android] added permission:', perm);
  }
}
fs.writeFileSync(manifestPath, m);

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const gradlePath = 'android/app/build.gradle';
let g = fs.readFileSync(gradlePath, 'utf8');
const versionName = process.env.APP_VERSION_NAME || pkg.version || '1.3.2';
const versionCode = process.env.APP_VERSION_CODE || String(6);
g = g.replace(/versionCode\s+\d+/, 'versionCode ' + versionCode);
g = g.replace(/versionName\s+"[^"]*"/, 'versionName "' + versionName + '"');
fs.writeFileSync(gradlePath, g);
console.log('[patch-android] versionName=' + versionName + ' versionCode=' + versionCode);
