// 小鱼背单词 · 原生语音识别插件（XySpeech）
// 目的：给「语音拼写」提供可靠的 Android SpeechRecognizer 封装
// 1) start() 立即返回，之后所有状态通过事件回传：state / rms / partial / result / error
// 2) 错误不再被吞掉：onError、无就绪、无声音、说完无结果都会有明确的 error 事件（含错误码与诊断信息）
// 3) 自动轮换引擎：标准引擎(听写模式) → 离线引擎(若设备支持) / 标准引擎(普通模式)，任一成功即用
// 4) 偶发 CLIENT/BUSY 换一个全新识别器重试一次；已收到部分结果后遇到 NO_MATCH/SPEECH_TIMEOUT/CLIENT 按正常结束处理
// 5) 稳重收尾：不抢跑引擎的 onResults（说完后最多等 6 秒；就绪后 8.5 秒无声音才判超时；5 秒未就绪判无响应）
// 6) 诊断：事件轨迹、是否检测到说话/麦克风电平峰值、系统语音识别服务包名、麦克风自测电平
package com.xiaoyu.vocab;

import android.Manifest;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.content.pm.ServiceInfo;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(
    name = "XySpeech",
    permissions = { @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }) }
)
public class XySpeechPlugin extends Plugin {

    private static final String TAG = "XySpeech";
    private static final int MODE_STD_DICTATION = 0;
    private static final int MODE_ON_DEVICE = 1;
    private static final int MODE_STD_PLAIN = 2;

    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private boolean listening = false;
    private long session = 0;
    private long genCounter = 0;

    private String language = "en-US";
    private boolean partialResults = true;
    private boolean allowOnDeviceFallback = true;

    private final List<Integer> plan = new ArrayList<>();
    private int attemptIndex = 0;

    private boolean usingOnDevice = false;
    private boolean retriedFresh = false;
    private String lastPartial = "";

    private long lastRmsTime = 0;
    private int rmsCount = 0;
    private boolean speechDetected = false;
    private int rmsPeak = 0;
    private int lastMicDb = -2; // -2 未自检；-1 自检失败；其余为 dBFS（-90..0）

    private String trace = "";

    // 每次尝试（attempt）的状态
    private boolean attemptFinished = true;
    private boolean readySeen = false;
    private boolean attemptHeard = false;
    private boolean partialTraced = false;

    @PluginMethod
    public void isAvailable(PluginCall call) {
        boolean standard = safeStandard();
        boolean onDevice = isOnDeviceSupported();
        JSObject ret = new JSObject();
        ret.put("available", standard || onDevice);
        ret.put("standard", standard);
        ret.put("onDevice", onDevice);
        ret.put("sdk", Build.VERSION.SDK_INT);
        ret.put("engine", queryEngine());
        call.resolve(ret);
    }

    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("sdk", Build.VERSION.SDK_INT);
        ret.put("standard", safeStandard());
        ret.put("onDevice", isOnDeviceSupported());
        ret.put("engine", queryEngine());
        ret.put("services", listRecognitionServices());
        ret.put("trace", trace);
        ret.put("heard", speechDetected || rmsPeak >= 12);
        ret.put("peak", rmsPeak);
        ret.put("micDb", lastMicDb);
        call.resolve(ret);
    }

    @PluginMethod
    public void start(final PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("permission", "PERMISSION_DENIED");
            return;
        }
        language = call.getString("language", "en-US");
        partialResults = call.getBoolean("partialResults", true);
        allowOnDeviceFallback = call.getBoolean("onDeviceFallback", true);

        final long sid = ++session;
        listening = false;
        lastPartial = "";
        retriedFresh = false;
        speechDetected = false;
        rmsPeak = 0;
        rmsCount = 0;
        lastMicDb = -2;
        trace = "";
        attemptFinished = true;
        readySeen = false;
        attemptHeard = false;
        partialTraced = false;

        plan.clear();
        plan.add(MODE_STD_DICTATION);
        if (allowOnDeviceFallback && isOnDeviceSupported()) {
            plan.add(MODE_ON_DEVICE);
        } else {
            plan.add(MODE_STD_PLAIN);
        }
        attemptIndex = 0;

        main.post(
            () -> {
                if (sid != session) {
                    resolveStarted(call, false);
                    return;
                }
                destroyRecognizer();
                boolean ok = createAndStart(sid, plan.get(attemptIndex));
                resolveStarted(call, ok);
                if (!ok) {
                    attemptFinished = true;
                    traceAdd("start_failed");
                    emit(sid, "error", errObj("start_failed", -1, "create speech recognizer failed"));
                    emit(sid, "state", stateObj("ended", usingOnDevice));
                }
            }
        );
    }

    private void resolveStarted(PluginCall call, boolean ok) {
        JSObject ret = new JSObject();
        ret.put("started", ok);
        try {
            call.resolve(ret);
        } catch (Throwable t) {
            Log.w(TAG, "resolveStarted", t);
        }
    }

    @PluginMethod
    public void stop(final PluginCall call) {
        main.post(
            () -> {
                if (recognizer != null && listening) {
                    try {
                        recognizer.stopListening();
                    } catch (Throwable t) {
                        Log.w(TAG, "stopListening failed", t);
                    }
                }
            }
        );
        call.resolve();
    }

    @PluginMethod
    public void cancel(final PluginCall call) {
        session++;
        listening = false;
        attemptFinished = true;
        main.post(this::destroyRecognizer);
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        session++;
        listening = false;
        attemptFinished = true;
        destroyRecognizer();
        super.handleOnDestroy();
    }

    private boolean alive(long sid, long g) {
        return sid == session && g == genCounter;
    }

    private boolean safeStandard() {
        try {
            return SpeechRecognizer.isRecognitionAvailable(getContext());
        } catch (Throwable t) {
            Log.w(TAG, "isRecognitionAvailable failed", t);
            return false;
        }
    }

    private boolean isOnDeviceSupported() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false;
        try {
            return SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
        } catch (Throwable t) {
            return false;
        }
    }

    private String queryEngine() {
        try {
            String svc = Settings.Secure.getString(
                getContext().getContentResolver(),
                "voice_recognition_service"
            );
            if (svc != null && !svc.isEmpty()) return svc;
        } catch (Throwable t) {
            // ignore
        }
        try {
            List<ResolveInfo> list = getContext()
                .getPackageManager()
                .queryIntentServices(new Intent(RecognitionService.SERVICE_INTERFACE), 0);
            if (list != null && !list.isEmpty()) {
                ServiceInfo si = list.get(0).serviceInfo;
                if (si != null) return si.packageName + "/" + si.name;
            }
        } catch (Throwable t) {
            // ignore
        }
        return "";
    }

    private String listRecognitionServices() {
        try {
            List<ResolveInfo> list = getContext()
                .getPackageManager()
                .queryIntentServices(new Intent(RecognitionService.SERVICE_INTERFACE), 0);
            StringBuilder sb = new StringBuilder();
            if (list != null) {
                for (ResolveInfo ri : list) {
                    if (ri.serviceInfo == null) continue;
                    if (sb.length() > 0) sb.append(", ");
                    sb.append(ri.serviceInfo.packageName);
                }
            }
            return sb.toString();
        } catch (Throwable t) {
            return "";
        }
    }

    private static String modeName(int mode) {
        if (mode == MODE_ON_DEVICE) return "onDevice";
        if (mode == MODE_STD_PLAIN) return "std-plain";
        return "std";
    }

    private boolean createAndStart(long sid, int mode) {
        boolean onDevice = mode == MODE_ON_DEVICE;
        final long g = ++genCounter;
        attemptFinished = false;
        readySeen = false;
        attemptHeard = false;
        partialTraced = false;
        try {
            SpeechRecognizer r;
            if (onDevice && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                r = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            } else {
                r = SpeechRecognizer.createSpeechRecognizer(getContext());
                if (onDevice) onDevice = false;
            }
            usingOnDevice = onDevice;
            recognizer = r;
            r.setRecognitionListener(new Listener(sid, g));

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, partialResults);
            if (mode == MODE_STD_DICTATION) {
                intent.putExtra("android.speech.extra.DICTATION_MODE", true);
            }
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
            r.startListening(intent);

            listening = true;
            lastRmsTime = 0;
            rmsCount = 0;
            traceAdd("started:" + (onDevice ? "onDevice" : modeName(mode)));
            emit(sid, "state", stateObj("started", onDevice));

            // 兜底 A：5 秒内引擎没有就绪 → 认为该引擎无响应
            main.postDelayed(
                () -> {
                    if (alive(sid, g) && !attemptFinished && !readySeen) {
                        failAttempt(sid, "no_ready", -1, "speech engine not ready in 5s");
                    }
                },
                5000
            );
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "createAndStart failed mode=" + mode, t);
            destroyRecognizer();
            if (mode == MODE_ON_DEVICE) {
                // 离线识别器创建失败：直接用标准引擎再试（视为最后一次尝试）
                attemptIndex = plan.size() - 1;
                return createAndStart(sid, MODE_STD_PLAIN);
            }
            return false;
        }
    }

    private void attemptAsync(final long sid, final int mode, long delay) {
        main.postDelayed(
            () -> {
                if (sid != session) return;
                if (!createAndStart(sid, mode)) {
                    attemptFinished = true;
                    traceAdd("start_failed");
                    emit(sid, "error", errObj("start_failed", -1, "create speech recognizer failed"));
                    emit(sid, "state", stateObj("ended", usingOnDevice));
                }
            },
            delay
        );
    }

    private void destroyRecognizer() {
        if (recognizer != null) {
            try {
                recognizer.cancel();
            } catch (Throwable t) {
                // ignore
            }
            try {
                recognizer.destroy();
            } catch (Throwable t) {
                // ignore
            }
            recognizer = null;
        }
        listening = false;
    }

    private void destroyLater(final long sid) {
        if (sid != session) return;
        main.postDelayed(
            () -> {
                if (sid == session) destroyRecognizer();
            },
            350
        );
    }

    private void handleError(long sid, long g, int error) {
        if (!alive(sid, g)) return;
        boolean hadPartial = lastPartial != null && !lastPartial.isEmpty();

        // 已有部分拼读结果时，把 NO_MATCH / SPEECH_TIMEOUT / CLIENT 视为正常结束
        if (
            hadPartial &&
            (error == SpeechRecognizer.ERROR_NO_MATCH ||
                error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ||
                error == SpeechRecognizer.ERROR_CLIENT)
        ) {
            attemptFinished = true;
            traceAdd("result");
            listening = false;
            emit(sid, "result", resultObj(lastPartial, usingOnDevice));
            emit(sid, "state", stateObj("ended", usingOnDevice));
            destroyLater(sid);
            return;
        }

        // 1) 偶发 CLIENT / BUSY：换一个全新识别器重试一次（同一个引擎）
        boolean transientErr = error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY;
        if (transientErr && !retriedFresh) {
            retriedFresh = true;
            attemptFinished = true;
            listening = false;
            traceAdd("retry:fresh");
            emit(sid, "state", stateObj("retryFresh", usingOnDevice));
            destroyRecognizer();
            attemptAsync(sid, plan.get(attemptIndex), 240);
            return;
        }

        failAttempt(sid, errCode(error), error, "android speech error " + error);
    }

    // 当前这次尝试失败：有备选引擎就自动轮换，否则带诊断回传错误
    private void failAttempt(final long sid, String code, int androidCode, String msg) {
        if (sid != session || attemptFinished) return;
        attemptFinished = true;
        listening = false;
        destroyRecognizer();
        traceAdd("error:" + code);

        if (attemptIndex + 1 < plan.size()) {
            attemptIndex++;
            retriedFresh = false;
            final int next = plan.get(attemptIndex);
            traceAdd("retry:" + modeName(next));
            JSObject st = stateObj("retry", next == MODE_ON_DEVICE);
            st.put("attempt", attemptIndex + 1);
            st.put("total", plan.size());
            emit(sid, "state", st);
            attemptAsync(sid, next, 240);
            return;
        }

        // 所有引擎都失败：若全程没检测到声音，用 AudioRecord 自测一次麦克风电平再回传
        if (!speechDetected && rmsPeak < 12) {
            micTestAsync(
                db -> {
                    if (sid != session) return;
                    lastMicDb = db;
                    emitFinalError(sid, code, androidCode, msg);
                }
            );
        } else {
            lastMicDb = -2;
            emitFinalError(sid, code, androidCode, msg);
        }
    }

    private void emitFinalError(long sid, String code, int androidCode, String msg) {
        emit(sid, "error", errObj(code, androidCode, msg));
        emit(sid, "state", stateObj("ended", usingOnDevice));
        destroyLater(sid);
    }

    private interface LevelCb {
        void onLevel(int db);
    }

    // 直接录 0.7 秒估算麦克风电平，区分“麦克风没声音”与“系统语音服务没接收声音”
    private void micTestAsync(final LevelCb cb) {
        Thread th = new Thread(
            () -> {
                int level = -1;
                AudioRecord rec = null;
                try {
                    int rate = 16000;
                    int minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                    if (minBuf > 0) {
                        rec =
                            new AudioRecord(
                                MediaRecorder.AudioSource.MIC,
                                rate,
                                AudioFormat.CHANNEL_IN_MONO,
                                AudioFormat.ENCODING_PCM_16BIT,
                                Math.max(minBuf, 4096)
                            );
                        if (rec.getState() == AudioRecord.STATE_INITIALIZED) {
                            int size = Math.max(1024, Math.min(minBuf, 4096));
                            short[] buf = new short[size];
                            rec.startRecording();
                            long end = SystemClock.elapsedRealtime() + 700;
                            double sum = 0;
                            long n = 0;
                            while (SystemClock.elapsedRealtime() < end) {
                                int r = rec.read(buf, 0, buf.length);
                                if (r > 0) {
                                    for (int i = 0; i < r; i++) {
                                        double v = buf[i] / 32768.0;
                                        sum += v * v;
                                    }
                                    n += r;
                                }
                            }
                            if (n > 0) {
                                double rms = Math.sqrt(sum / n);
                                double db = 20 * Math.log10(rms + 1e-9);
                                if (db < -90) db = -90;
                                if (db > 0) db = 0;
                                level = (int) Math.round(db);
                            }
                        }
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "micTest failed", t);
                } finally {
                    if (rec != null) {
                        try {
                            rec.stop();
                        } catch (Throwable t) {
                            // ignore
                        }
                        try {
                            rec.release();
                        } catch (Throwable t) {
                            // ignore
                        }
                    }
                }
                final int lv = level;
                main.post(
                    () -> {
                        try {
                            cb.onLevel(lv);
                        } catch (Throwable t) {
                            Log.w(TAG, "micTest callback failed", t);
                        }
                    }
                );
            },
            "XySpeechMicTest"
        );
        th.setDaemon(true);
        th.start();
    }

    private class Listener implements RecognitionListener {

        private final long sid;
        private final long g;

        Listener(long sid, long g) {
            this.sid = sid;
            this.g = g;
        }

        @Override
        public void onReadyForSpeech(Bundle params) {
            if (!alive(sid, g)) return;
            readySeen = true;
            traceAdd("ready");
            emit(sid, "state", stateObj("ready", usingOnDevice));

            // 兜底 B：就绪后 8.5 秒仍没听到任何说话/部分结果 → 判无声音
            main.postDelayed(
                () -> {
                    if (alive(sid, g) && !attemptFinished && !attemptHeard && lastPartial.isEmpty()) {
                        failAttempt(sid, "speech_timeout", 6, "no speech detected in 8.5s");
                    }
                },
                8500
            );
        }

        @Override
        public void onBeginningOfSpeech() {
            if (!alive(sid, g)) return;
            speechDetected = true;
            attemptHeard = true;
            traceAdd("speech");
            emit(sid, "state", stateObj("speech", usingOnDevice));
        }

        @Override
        public void onRmsChanged(float rmsdB) {
            if (!alive(sid, g)) return;
            long now = SystemClock.elapsedRealtime();
            if (now - lastRmsTime < 90 || rmsCount > 1500) return;
            lastRmsTime = now;
            rmsCount++;
            double lv = (rmsdB + 2.0) / 12.0;
            if (lv < 0) lv = 0;
            if (lv > 1) lv = 1;
            int level = (int) Math.round(lv * 100);
            if (level > rmsPeak) rmsPeak = level;
            if (level >= 10) {
                speechDetected = true;
                attemptHeard = true;
            }
            JSObject o = new JSObject();
            o.put("level", level);
            emit(sid, "rms", o);
        }

        @Override
        public void onBufferReceived(byte[] buffer) {}

        @Override
        public void onEndOfSpeech() {
            if (!alive(sid, g)) return;
            traceAdd("endOfSpeech");
            listening = false;
            emit(sid, "state", stateObj("endOfSpeech", usingOnDevice));

            // 兜底 C：说完后 6 秒仍没有最终结果/错误 → 判无结果（不抢跑，给慢引擎留足时间）
            main.postDelayed(
                () -> {
                    if (alive(sid, g) && !attemptFinished) {
                        failAttempt(sid, "no_result", -3, "no result 6s after end of speech");
                    }
                },
                6000
            );
        }

        @Override
        public void onPartialResults(Bundle results) {
            if (!alive(sid, g)) return;
            String t = firstMatch(results);
            if (t != null && !t.isEmpty() && !t.equals(lastPartial)) {
                speechDetected = true;
                attemptHeard = true;
                if (!partialTraced) {
                    partialTraced = true;
                    traceAdd("partial");
                }
                lastPartial = t;
                JSObject o = new JSObject();
                o.put("text", t);
                emit(sid, "partial", o);
            }
        }

        @Override
        public void onResults(Bundle results) {
            if (!alive(sid, g)) return;
            String t = firstMatch(results);
            String text = (t != null && !t.isEmpty()) ? t : lastPartial;
            if (text == null || text.isEmpty()) {
                failAttempt(sid, "no_match", -2, "empty result");
                return;
            }
            attemptFinished = true;
            traceAdd("result");
            listening = false;
            emit(sid, "result", resultObj(text, usingOnDevice));
            emit(sid, "state", stateObj("ended", usingOnDevice));
            destroyLater(sid);
        }

        @Override
        public void onError(int error) {
            handleError(sid, g, error);
        }

        @Override
        public void onEvent(int eventType, Bundle params) {}
    }

    private void traceAdd(String s) {
        if (trace.length() > 0) trace = trace + "\u2192" + s;
        else trace = s;
        if (trace.length() > 300) trace = trace.substring(trace.length() - 300);
    }

    private void emit(long sid, String event, JSObject data) {
        if (sid != session) return;
        try {
            notifyListeners(event, data);
        } catch (Throwable t) {
            Log.w(TAG, "notifyListeners failed: " + event, t);
        }
    }

    private static JSObject stateObj(String status, boolean onDevice) {
        JSObject o = new JSObject();
        o.put("status", status);
        o.put("onDevice", onDevice);
        return o;
    }

    private static JSObject resultObj(String text, boolean onDevice) {
        JSObject o = new JSObject();
        o.put("text", text == null ? "" : text);
        o.put("onDevice", onDevice);
        return o;
    }

    private JSObject errObj(String code, int androidCode, String message) {
        JSObject o = new JSObject();
        o.put("code", code);
        o.put("androidCode", androidCode);
        o.put("message", message == null ? "" : message);
        o.put("trace", trace);
        o.put("heard", speechDetected || rmsPeak >= 12);
        o.put("peak", rmsPeak);
        o.put("micDb", lastMicDb);
        o.put("engine", queryEngine());
        o.put("sdk", Build.VERSION.SDK_INT);
        o.put("standard", safeStandard());
        o.put("onDevice", isOnDeviceSupported());
        return o;
    }

    private static String firstMatch(Bundle b) {
        if (b == null) return null;
        ArrayList<String> m = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (m != null && !m.isEmpty()) return m.get(0);
        return null;
    }

    private static String errCode(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                return "network_timeout";
            case SpeechRecognizer.ERROR_NETWORK:
                return "network";
            case SpeechRecognizer.ERROR_AUDIO:
                return "audio";
            case SpeechRecognizer.ERROR_SERVER:
                return "server";
            case SpeechRecognizer.ERROR_CLIENT:
                return "client";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "speech_timeout";
            case SpeechRecognizer.ERROR_NO_MATCH:
                return "no_match";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "busy";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "permission";
            case SpeechRecognizer.ERROR_TOO_MANY_REQUESTS:
                return "too_many_requests";
            case SpeechRecognizer.ERROR_SERVER_DISCONNECTED:
                return "server_disconnected";
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
                return "language_not_supported";
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE:
                return "language_unavailable";
            default:
                return "error_" + error;
        }
    }
}
