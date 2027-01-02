// 在 `npx cap add android` / `cap sync` 之后修补生成的 Android 工程（本地构建与 GitHub Actions 共用）
// 1) 声明权限：定时提醒（SCHEDULE_EXACT_ALARM / VIBRATE）与语音识别麦克风（RECORD_AUDIO）
// 2) 声明 Android 11+ 包可见性 queries：语音识别服务 android.speech.RecognitionService
// 3) 安装自研原生插件 XySpeech（native/XySpeechPlugin.java），并在 MainActivity 注册
// 4) 同步 package.json 的版本号与递增 versionCode
import fs from 'fs';
import path from 'path';

const manifestPath = 'android/app/src/main/AndroidManifest.xml';
let m = fs.readFileSync(manifestPath, 'utf8');
const extraPerms = [
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.VIBRATE',
  'android.permission.RECORD_AUDIO'
];
for (const perm of extraPerms) {
  if (!m.includes(perm)) {
    const line = '    <uses-permission android:name="' + perm + '" />\n';
    m = m.replace('</manifest>', line + '</manifest>');
    console.log('[patch-android] added permission:', perm);
  }
}
// Android 11+ 需要 queries 才能发现系统语音识别服务
if (!m.includes('android.speech.RecognitionService')) {
  const queries =
    '    <queries>\n' +
    '        <intent>\n' +
    '            <action android:name="android.speech.RecognitionService" />\n' +
    '        </intent>\n' +
    '    </queries>\n';
  m = m.replace('</manifest>', queries + '</manifest>');
  console.log('[patch-android] added queries: android.speech.RecognitionService');
}
fs.writeFileSync(manifestPath, m);

// 安装自研原生语音插件
const javaDir = 'android/app/src/main/java/com/xiaoyu/vocab';
fs.mkdirSync(javaDir, { recursive: true });
const pluginSrc = fs.readFileSync('native/XySpeechPlugin.java', 'utf8');
fs.writeFileSync(path.join(javaDir, 'XySpeechPlugin.java'), pluginSrc);
console.log('[patch-android] installed XySpeechPlugin.java');

const mainActivityPath = path.join(javaDir, 'MainActivity.java');
let mainActivity = fs.readFileSync(mainActivityPath, 'utf8');
if (!mainActivity.includes('registerPlugin(XySpeechPlugin.class)')) {
  mainActivity =
    'package com.xiaoyu.vocab;\n\n' +
    'import android.os.Bundle;\n' +
    'import com.getcapacitor.BridgeActivity;\n\n' +
    'public class MainActivity extends BridgeActivity {\n' +
    '    @Override\n' +
    '    public void onCreate(Bundle savedInstanceState) {\n' +
    '        registerPlugin(XySpeechPlugin.class);\n' +
    '        super.onCreate(savedInstanceState);\n' +
    '    }\n' +
    '}\n';
  fs.writeFileSync(mainActivityPath, mainActivity);
  console.log('[patch-android] registered XySpeechPlugin in MainActivity');
}

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const gradlePath = 'android/app/build.gradle';
let g = fs.readFileSync(gradlePath, 'utf8');
const versionName = process.env.APP_VERSION_NAME || pkg.version || '1.4.5';
const versionCode = process.env.APP_VERSION_CODE || String(17);
g = g.replace(/versionCode\s+\d+/, 'versionCode ' + versionCode);
g = g.replace(/versionName\s+"[^"]*"/, 'versionName "' + versionName + '"');
fs.writeFileSync(gradlePath, g);
console.log('[patch-android] versionName=' + versionName + ' versionCode=' + versionCode);
