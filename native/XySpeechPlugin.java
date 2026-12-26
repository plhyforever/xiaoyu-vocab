// 小鱼背单词 · 原生语音识别插件（XySpeech）
// 目的：给「语音拼写」提供可靠的 Android SpeechRecognizer 封装
// 1) start() 立即返回，之后所有状态通过事件回传：state / rms / partial / result / error
// 2) 错误不再被吞掉：onError 一定转成 error 事件（含错误码），页面可给出具体原因
// 3) 自动重试：偶发 CLIENT/BUSY 换一个全新识别器重试一次；在线引擎连不上时自动改用设备离线识别
// 4) 已收到部分识别结果后遇到 NO_MATCH / SPEECH_TIMEOUT / CLIENT，按正常结束处理并回传已有结果
package com.xiaoyu.vocab;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.RecognitionListener;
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

@CapacitorPlugin(
    name = "XySpeech",
    permissions = { @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }) }
)
public class XySpeechPlugin extends Plugin {

    private static final String TAG = "XySpeech";

    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private boolean listening = false;
    private long session = 0;

    private String language = "en-US";
    private boolean partialResults = true;
    private boolean allowOnDeviceFallback = true;
    private boolean usingOnDevice = false;
    private boolean retriedFresh = false;
    private boolean retriedOnDevice = false;
    private String lastPartial = "";

    private long lastRmsTime = 0;
    private int rmsCount = 0;

    @PluginMethod
    public void isAvailable(PluginCall call) {
        boolean standard = false;
        boolean onDevice = false;
        try {
            standard = SpeechRecognizer.isRecognitionAvailable(getContext());
        } catch (Throwable t) {
            Log.w(TAG, "isRecognitionAvailable failed", t);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                onDevice = SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
            } catch (Throwable t) {
                Log.w(TAG, "isOnDeviceRecognitionAvailable failed", t);
            }
        }
        JSObject ret = new JSObject();
        ret.put("available", standard || onDevice);
        ret.put("standard", standard);
        ret.put("onDevice", onDevice);
        ret.put("sdk", Build.VERSION.SDK_INT);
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
        final boolean preferOnDevice = call.getBoolean("onDevice", false);

        final long sid = ++session;
        listening = false;
        lastPartial = "";
        retriedFresh = false;
        retriedOnDevice = false;

        main.post(
            () -> {
                if (sid != session) {
                    resolveStarted(call, false);
                    return;
                }
                destroyRecognizer();
                boolean ok = createAndStart(sid, preferOnDevice && isOnDeviceSupported());
                resolveStarted(call, ok);
                if (!ok) {
                    emit(sid, "error", errObj("start_failed", -1, "create speech recognizer failed"));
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
        main.post(this::destroyRecognizer);
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        session++;
        listening = false;
        destroyRecognizer();
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
    }

    private boolean isOnDeviceSupported() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false;
        try {
            return SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext());
        } catch (Throwable t) {
            return false;
        }
    }

    private boolean createAndStart(long sid, boolean onDevice) {
        try {
            SpeechRecognizer r;
            if (onDevice && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                r = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            } else {
                r = SpeechRecognizer.createSpeechRecognizer(getContext());
                onDevice = false;
            }
            usingOnDevice = onDevice;
            recognizer = r;
            r.setRecognitionListener(new Listener(sid));

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, partialResults);
            intent.putExtra("android.speech.extra.DICTATION_MODE", partialResults);
            intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
            r.startListening(intent);

            listening = true;
            lastRmsTime = 0;
            rmsCount = 0;
            emit(sid, "state", stateObj("started", usingOnDevice));
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "createAndStart failed (onDevice=" + onDevice + ")", t);
            destroyRecognizer();
            if (onDevice) {
                // 离线识别器创建失败：退回标准识别器再试一次
                return createAndStart(sid, false);
            }
            return false;
        }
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

    private void handleError(final long sid, int error) {
        if (sid != session) return;
        boolean hadPartial = lastPartial != null && !lastPartial.isEmpty();

        // 已有部分拼读结果时，把 NO_MATCH / SPEECH_TIMEOUT / CLIENT 视为正常结束
        if (
            hadPartial &&
            (error == SpeechRecognizer.ERROR_NO_MATCH ||
                error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ||
                error == SpeechRecognizer.ERROR_CLIENT)
        ) {
            listening = false;
            emit(sid, "result", resultObj(lastPartial, usingOnDevice));
            emit(sid, "state", stateObj("ended", usingOnDevice));
            destroyLater(sid);
            return;
        }

        // 1) 偶发 CLIENT / BUSY：换一个全新识别器重试一次
        boolean transientErr = error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY;
        if (transientErr && !retriedFresh) {
            retriedFresh = true;
            listening = false;
            emit(sid, "state", stateObj("retry", usingOnDevice));
            destroyRecognizer();
            final boolean od = usingOnDevice;
            main.postDelayed(
                () -> {
                    if (sid == session) createAndStart(sid, od);
                },
                240
            );
            return;
        }

        // 2) 在线引擎连不上 / 服务异常：自动改用设备离线识别再试
        boolean netErr =
            error == SpeechRecognizer.ERROR_NETWORK ||
            error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT ||
            error == SpeechRecognizer.ERROR_SERVER ||
            error == SpeechRecognizer.ERROR_SERVER_DISCONNECTED ||
            error == SpeechRecognizer.ERROR_TOO_MANY_REQUESTS;
        if (netErr && allowOnDeviceFallback && !usingOnDevice && !retriedOnDevice && isOnDeviceSupported()) {
            retriedOnDevice = true;
            listening = false;
            emit(sid, "state", stateObj("retry", true));
            destroyRecognizer();
            main.postDelayed(
                () -> {
                    if (sid == session) createAndStart(sid, true);
                },
                240
            );
            return;
        }

        listening = false;
        emit(sid, "error", errObj(errCode(error), error, "android speech error " + error));
        emit(sid, "state", stateObj("ended", usingOnDevice));
        destroyLater(sid);
    }

    private class Listener implements RecognitionListener {

        private final long sid;

        Listener(long sid) {
            this.sid = sid;
        }

        @Override
        public void onReadyForSpeech(Bundle params) {
            emit(sid, "state", stateObj("ready", usingOnDevice));
        }

        @Override
        public void onBeginningOfSpeech() {
            emit(sid, "state", stateObj("speech", usingOnDevice));
        }

        @Override
        public void onRmsChanged(float rmsdB) {
            long now = SystemClock.elapsedRealtime();
            if (now - lastRmsTime < 90 || rmsCount > 900) return;
            lastRmsTime = now;
            rmsCount++;
            double lv = (rmsdB + 2.0) / 12.0;
            if (lv < 0) lv = 0;
            if (lv > 1) lv = 1;
            JSObject o = new JSObject();
            o.put("level", (int) Math.round(lv * 100));
            emit(sid, "rms", o);
        }

        @Override
        public void onBufferReceived(byte[] buffer) {}

        @Override
        public void onEndOfSpeech() {
            listening = false;
            emit(sid, "state", stateObj("endOfSpeech", usingOnDevice));
        }

        @Override
        public void onPartialResults(Bundle results) {
            String t = firstMatch(results);
            if (t != null && !t.isEmpty() && !t.equals(lastPartial)) {
                lastPartial = t;
                JSObject o = new JSObject();
                o.put("text", t);
                emit(sid, "partial", o);
            }
        }

        @Override
        public void onResults(Bundle results) {
            listening = false;
            String t = firstMatch(results);
            String text = (t != null && !t.isEmpty()) ? t : lastPartial;
            emit(sid, "result", resultObj(text, usingOnDevice));
            emit(sid, "state", stateObj("ended", usingOnDevice));
            destroyLater(sid);
        }

        @Override
        public void onError(int error) {
            handleError(sid, error);
        }

        @Override
        public void onEvent(int eventType, Bundle params) {}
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

    private static JSObject errObj(String code, int androidCode, String message) {
        JSObject o = new JSObject();
        o.put("code", code);
        o.put("androidCode", androidCode);
        o.put("message", message == null ? "" : message);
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
