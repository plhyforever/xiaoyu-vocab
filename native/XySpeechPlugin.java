// 小鱼背单词 · 原生语音识别插件（XySpeech）
// 面向「一个字母一个字母拼读」的安卓 SpeechRecognizer 封装
// 1) start() 立即返回，之后所有状态通过事件回传：state / rms / partial / result / error
// 2) 默认非流式 + 多候选 + 短静默断句，避免逐字母拼读时引擎一直等到 SPEECH_TIMEOUT
// 3) 四档引擎自动轮换：标准(非流式) → 标准(离线优先) → 设备端识别 → 标准(流式兜底)
// 4) 不并行占用麦克风：电平条与「是否收到声音」完全来自 SpeechRecognizer 自身回调，避免与系统语音服务抢麦导致引擎无法就绪
// 5) 全部回调带会话序号与代次校验，切换页面或重开学习不会串会话
// 6) 诊断：事件轨迹、引擎收音峰值、失败后独立麦克风自检电平、系统语音识别服务包名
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
    private static final int MODE_STD_PLAIN = 0;
    private static final int MODE_STD_OFFLINE = 1;
    private static final int MODE_ON_DEVICE = 2;
    private static final int MODE_STD_PARTIAL = 3;

    private static final long FIRST_SPEECH_WAIT_MS = 15000;
    private static final long RESULT_WAIT_MS = 9000;
    private static final long READY_WAIT_MS = 8000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private boolean listening = false;
    private long session = 0;
    private long genCounter = 0;

    private String language = "en-US";
    private boolean partialResults = false;
    private boolean onDeviceFallback = true;
    private int maxResults = 5;

    private final List<Integer> plan = new ArrayList<>();
    private int attemptIndex = 0;
    private boolean usingOnDevice = false;
    private boolean retriedFresh = false;
    private String lastPartial = "";

    private int enginePeakLevel = 0;
    private int micDb = -2;       // 失败后自检：-2 未测；-1 失败；其余为真实 dBFS
    private int micPeakDb = -2;
    private boolean speechDetected = false;
    private long lastRmsEmit = 0;
    private Runnable readyTimeout;
    private Runnable firstSpeechTimeout;

    private String trace = "";
    private String primaryCode = "";
    private int primaryAndroid = 0;
    private String primaryMsg = "";

    // 单次尝试状态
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
        ret.put("heard", engineHeard());
        ret.put("peak", enginePeakLevel);
        ret.put("micDb", micDb);
        ret.put("micPeakDb", micPeakDb);
        call.resolve(ret);
    }

    @PluginMethod
    public void start(final PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("permission", "PERMISSION_DENIED");
            return;
        }
        language = call.getString("language", "en-US");
        // 默认关闭流式：逐字母拼读时，非流式整句结果通常更完整，也更少触发引擎超时
        partialResults = call.getBoolean("partialResults", false);
        onDeviceFallback = call.getBoolean("onDeviceFallback", true);
        maxResults = call.getInt("maxResults", 5);
        if (maxResults < 1) maxResults = 1;
        if (maxResults > 5) maxResults = 5;

        final long sid = ++session;
        listening = false;
        lastPartial = "";
        retriedFresh = false;
        speechDetected = false;
        enginePeakLevel = 0;
        micDb = -2;
        micPeakDb = -2;
        lastRmsEmit = 0;
        trace = "";
        primaryCode = "";
        primaryAndroid = 0;
        primaryMsg = "";
        attemptFinished = true;
        readySeen = false;
        attemptHeard = false;
        partialTraced = false;
        removeTimers();

        buildPlan();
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

    private void buildPlan() {
        plan.clear();
        plan.add(MODE_STD_PLAIN);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) plan.add(MODE_STD_OFFLINE);
        if (onDeviceFallback && isOnDeviceSupported()) plan.add(MODE_ON_DEVICE);
        partialResults = false;
        plan.add(MODE_STD_PARTIAL); // 流式兜底：仅部分服务只在流式下返回结果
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
        removeTimers();
        main.post(this::destroyRecognizer);
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        session++;
        listening = false;
        attemptFinished = true;
        removeTimers();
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
        if (mode == MODE_STD_OFFLINE) return "std-offline";
        if (mode == MODE_ON_DEVICE) return "onDevice";
        if (mode == MODE_STD_PARTIAL) return "std-partial";
        return "std";
    }

    private boolean engineHeard() {
        return speechDetected || enginePeakLevel >= 8;
    }

    private void removeTimers() {
        if (readyTimeout != null) {
            main.removeCallbacks(readyTimeout);
            readyTimeout = null;
        }
        if (firstSpeechTimeout != null) {
            main.removeCallbacks(firstSpeechTimeout);
            firstSpeechTimeout = null;
        }
    }

    private boolean createAndStart(long sid, int mode) {
        boolean onDevice = mode == MODE_ON_DEVICE;
        final long g = ++genCounter;
        attemptFinished = false;
        readySeen = false;
        attemptHeard = false;
        partialTraced = false;
        removeTimers();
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
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, maxResults);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, mode == MODE_STD_PARTIAL);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
            // 逐字母停顿比正常说话略长，但仍要比系统默认的 5~8 秒短，避免一直等到超时
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 250);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1800);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 3000);
            if (mode == MODE_STD_OFFLINE && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            }
            r.startListening(intent);

            listening = true;
            enginePeakLevel = 0;
            lastRmsEmit = 0;
            traceAdd("started:" + (onDevice ? "onDevice" : modeName(mode)));
            emit(sid, "state", stateObj("started", onDevice));

            // 兜底 A：8 秒内引擎既没就绪、也没给过任何收音回调 → 认为该引擎无响应
            readyTimeout =
                () -> {
                    readyTimeout = null;
                    if (alive(sid, g) && !attemptFinished && !readySeen && !attemptHeard
                        && enginePeakLevel == 0 && lastPartial.isEmpty()) {
                        failAttempt(sid, "no_ready", -1, "speech engine not ready in 8s");
                    }
                };
            main.postDelayed(readyTimeout, READY_WAIT_MS);

            // 兜底 B：15 秒内引擎始终没收到任何语音/结果 → 判无声（不依赖 ready 事件）
            firstSpeechTimeout =
                () -> {
                    firstSpeechTimeout = null;
                    if (alive(sid, g) && !attemptFinished && !attemptHeard && lastPartial.isEmpty()) {
                        failAttempt(sid, "speech_timeout", 6, "no speech detected in 15s");
                    }
                };
            main.postDelayed(firstSpeechTimeout, FIRST_SPEECH_WAIT_MS);
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "createAndStart failed mode=" + mode, t);
            destroyRecognizer();
            if (mode == MODE_ON_DEVICE || mode == MODE_STD_OFFLINE) {
                return createAndStart(sid, MODE_STD_PARTIAL);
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
            finishWithText(sid, lastPartial, usingOnDevice, "partial", null);
            return;
        }

        // 权限缺失直接结束，不必轮换
        if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
            attemptFinished = true;
            listening = false;
            removeTimers();
            traceAdd("error:permission");
            emitFinalError(sid, "permission", error, "android speech permission denied");
            return;
        }

        // 偶发 CLIENT / BUSY：换一个全新识别器重试一次（同一个引擎）
        boolean transientErr = error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY;
        if (transientErr && !retriedFresh) {
            retriedFresh = true;
            attemptFinished = true;
            listening = false;
            removeTimers();
            traceAdd("retry:fresh");
            emit(sid, "state", stateObj("retryFresh", usingOnDevice));
            destroyRecognizer();
            attemptAsync(sid, plan.get(attemptIndex), 240);
            return;
        }

        failAttempt(sid, errCode(error), error, "android speech error " + error);
    }

    private void finishWithText(long sid, String text, boolean onDevice, String tag, List<String> alternatives) {
        attemptFinished = true;
        traceAdd(tag);
        listening = false;
        removeTimers();
        emit(sid, "result", resultObj(text, onDevice, alternatives));
        emit(sid, "state", stateObj("ended", onDevice));
        destroyLater(sid);
    }

    private static boolean envFatal(String code) {
        return "network".equals(code) || "network_timeout".equals(code)
            || "server".equals(code) || "server_disconnected".equals(code)
            || "language_unavailable".equals(code) || "language_not_supported".equals(code)
            || "permission".equals(code) || "too_many_requests".equals(code);
    }

    private static boolean importantCode(String code) {
        return envFatal(code) || "audio".equals(code);
    }

    // 当前这次尝试失败：有备选引擎就自动轮换，否则带诊断回传错误
    private void failAttempt(final long sid, String code, int androidCode, String msg) {
        if (sid != session || attemptFinished) return;
        attemptFinished = true;
        listening = false;
        removeTimers();
        destroyRecognizer();
        traceAdd("error:" + code);
        // 第一次错误往往最接近根因；后续若出现环境类错误（网络/语言包/权限）则以其为准
        if (primaryCode.isEmpty() || (!importantCode(primaryCode) && importantCode(code))) {
            primaryCode = code;
            primaryAndroid = androidCode;
            primaryMsg = msg;
        }

        // 计算下一个可尝试的引擎档位（按需跳过无意义的重复）
        int nextIdx = attemptIndex + 1;
        while (nextIdx < plan.size()) {
            final int next = plan.get(nextIdx);
            // 网络/语言包类错误下，同一引擎的流式档不会更好，直接结束
            if (next == MODE_STD_PARTIAL && envFatal(code)) {
                traceAdd("skip:std-partial");
                nextIdx = plan.size();
                break;
            }
            // 引擎未就绪时，同引擎的离线优先档参数几乎相同，直接跳到下一档
            if (next == MODE_STD_OFFLINE && "no_ready".equals(code)) {
                traceAdd("skip:std-offline");
                nextIdx++;
                continue;
            }
            break;
        }
        if (nextIdx < plan.size()) {
            attemptIndex = nextIdx;
            final int next = plan.get(attemptIndex);
            retriedFresh = false;
            traceAdd("retry:" + modeName(next));
            JSObject st = stateObj("retry", next == MODE_ON_DEVICE);
            st.put("attempt", attemptIndex + 1);
            st.put("total", plan.size());
            emit(sid, "state", st);
            attemptAsync(sid, next, 240);
            return;
        }

        final String finalCodeRaw = primaryCode.isEmpty() ? code : primaryCode;
        final int finalAndroid = primaryCode.isEmpty() ? androidCode : primaryAndroid;
        final String finalMsg = primaryCode.isEmpty() ? msg : primaryMsg;

        // 语音引擎全程没收到声音时，销毁识别器后独立自检一次麦克风，区分「麦克风没声音」与「引擎没响应」
        if (!engineHeard() && micDb == -2) {
            micTestAsync(
                db -> {
                    if (sid != session) return;
                    micDb = db;
                    if (db > micPeakDb) micPeakDb = db;
                    emitFinalError(sid, finalCodeRaw, finalAndroid, finalMsg);
                }
            );
        } else {
            emitFinalError(sid, finalCodeRaw, finalAndroid, finalMsg);
        }
    }

    private void emitFinalError(long sid, String code, int androidCode, String msg) {
        // 引擎超时但确实收到过声音：说明是引擎没识别出英文拼读，而不是没听到
        String finalCode = code;
        if ("speech_timeout".equals(finalCode) && !engineHeard()) finalCode = "no_speech";
        emit(sid, "error", errObj(finalCode, androidCode, msg));
        emit(sid, "state", stateObj("ended", usingOnDevice));
        destroyLater(sid);
    }

    private interface LevelCb {
        void onLevel(int db);
    }

    // 直接录 0.7 秒估算麦克风电平（仅在识别失败、识别器已销毁后执行，不与引擎抢麦）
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
            if (readyTimeout != null) {
                main.removeCallbacks(readyTimeout);
                readyTimeout = null;
            }
            traceAdd("ready");
            emit(sid, "state", stateObj("ready", usingOnDevice));
        }

        @Override
        public void onBeginningOfSpeech() {
            if (!alive(sid, g)) return;
            speechDetected = true;
            attemptHeard = true;
            removeTimers();
            traceAdd("speech");
            emit(sid, "state", stateObj("speech", usingOnDevice));
        }

        @Override
        public void onRmsChanged(float rmsdB) {
            if (!alive(sid, g)) return;
            // 兼容两类引擎：文档压缩刻度 -2..10 与真实 dBFS -100..0
            double lv = rmsdB >= -2.1f && rmsdB <= 10.5f
                ? (rmsdB + 2.0) / 12.0
                : (rmsdB + 65.0) / 55.0;
            if (lv < 0) lv = 0;
            if (lv > 1) lv = 1;
            int level = (int) Math.round(lv * 100);
            if (level > enginePeakLevel) enginePeakLevel = level;
            if (level >= 8) {
                speechDetected = true;
                attemptHeard = true;
                removeTimers();
            }
            long now = SystemClock.elapsedRealtime();
            if (now - lastRmsEmit < 90) return;
            lastRmsEmit = now;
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
            removeTimers();
            emit(sid, "state", stateObj("endOfSpeech", usingOnDevice));

            // 兜底 C：说完后 9 秒仍没有最终结果/错误 → 换下一个引擎
            main.postDelayed(
                () -> {
                    if (alive(sid, g) && !attemptFinished) {
                        failAttempt(sid, "no_result", -3, "no result 9s after end of speech");
                    }
                },
                RESULT_WAIT_MS
            );
        }

        @Override
        public void onPartialResults(Bundle results) {
            if (!alive(sid, g)) return;
            String t = firstMatch(results);
            if (t != null && !t.isEmpty() && !t.equals(lastPartial)) {
                speechDetected = true;
                attemptHeard = true;
                removeTimers();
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
            List<String> alts = allMatches(results);
            if ((text == null || text.isEmpty()) && alts.isEmpty()) {
                failAttempt(sid, "no_match", -2, "empty result");
                return;
            }
            finishWithText(sid, text, usingOnDevice, "result", alts);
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

    private static JSObject resultObj(String text, boolean onDevice, List<String> alternatives) {
        JSObject o = new JSObject();
        o.put("text", text == null ? "" : text);
        o.put("onDevice", onDevice);
        if (alternatives != null && !alternatives.isEmpty()) {
            o.put("alternativesJson", toJsonArray(alternatives));
        }
        return o;
    }

    private static String toJsonArray(List<String> list) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < list.size(); i++) {
            if (i > 0) sb.append(",");
            String s = list.get(i).replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ");
            sb.append("\"").append(s).append("\"");
        }
        return sb.append("]").toString();
    }

    private JSObject errObj(String code, int androidCode, String message) {
        JSObject o = new JSObject();
        o.put("code", code);
        o.put("androidCode", androidCode);
        o.put("message", message == null ? "" : message);
        o.put("trace", trace);
        o.put("heard", engineHeard());
        o.put("peak", enginePeakLevel);
        o.put("micDb", micDb);
        o.put("micPeakDb", micPeakDb);
        o.put("engine", queryEngine());
        o.put("sdk", Build.VERSION.SDK_INT);
        o.put("standard", safeStandard());
        o.put("onDevice", isOnDeviceSupported());
        return o;
    }

    private static List<String> allMatches(Bundle b) {
        List<String> out = new ArrayList<>();
        if (b == null) return out;
        ArrayList<String> m = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (m != null) {
            for (String s : m) {
                if (s != null && !s.isEmpty()) out.add(s);
                if (out.size() >= 5) break;
            }
        }
        return out;
    }

    private static String firstMatch(Bundle b) {
        List<String> m = allMatches(b);
        return m.isEmpty() ? null : m.get(0);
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
