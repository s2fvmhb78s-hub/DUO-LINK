package com.example.duolink;   // the installer script rewrites this line to your app's package

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.provider.Telephony;
import android.telephony.SmsManager;
import android.telephony.SmsMessage;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * DuoLink real-SMS plugin. NOT COMPILED OR TESTED by the author (no Android SDK was available).
 *  - send({to, body}): sends one text through the phone's SIM (no internet needed)
 *  - event "smsReceived" {from, body}: only texts whose body starts with "DL:" are passed to JavaScript
 * Texts that are not DuoLink's are never read by the app.
 */
@CapacitorPlugin(
    name = "DuoLinkSms",
    permissions = { @Permission(alias = "sms", strings = { Manifest.permission.SEND_SMS, Manifest.permission.RECEIVE_SMS }) }
)
public class DuoLinkSmsPlugin extends Plugin {
    private static final String PREFIX = "DL:";
    private BroadcastReceiver receiver;

    @Override
    public void load() {
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                SmsMessage[] msgs = Telephony.Sms.Intents.getMessagesFromIntent(intent);
                if (msgs == null) return;
                // a long text arrives in several PDUs: join the pieces from the same sender
                Map<String, StringBuilder> bySender = new LinkedHashMap<>();
                for (SmsMessage m : msgs) {
                    String from = m.getOriginatingAddress();
                    if (from == null) continue;
                    StringBuilder sb = bySender.get(from);
                    if (sb == null) { sb = new StringBuilder(); bySender.put(from, sb); }
                    sb.append(m.getMessageBody());
                }
                for (Map.Entry<String, StringBuilder> e : bySender.entrySet()) {
                    String body = e.getValue().toString();
                    if (!body.startsWith(PREFIX)) continue;      // ignore every non-DuoLink text
                    JSObject o = new JSObject();
                    o.put("from", e.getKey());
                    o.put("body", body);
                    notifyListeners("smsReceived", o);
                }
            }
        };
        IntentFilter filter = new IntentFilter(Telephony.Sms.Intents.SMS_RECEIVED_ACTION);
        if (Build.VERSION.SDK_INT >= 33) {
            getContext().registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED);
        } else {
            getContext().registerReceiver(receiver, filter);
        }
    }

    @Override
    protected void handleOnDestroy() {
        try { getContext().unregisterReceiver(receiver); } catch (Exception ignored) { }
    }

    @PluginMethod
    public void send(PluginCall call) {
        if (getPermissionState("sms") != PermissionState.GRANTED) {
            requestPermissionForAlias("sms", call, "smsPermissionCallback");
            return;
        }
        doSend(call);
    }

    @PermissionCallback
    private void smsPermissionCallback(PluginCall call) {
        if (getPermissionState("sms") == PermissionState.GRANTED) doSend(call);
        else call.reject("SMS permission denied");
    }

    private void doSend(PluginCall call) {
        String to = call.getString("to");
        String body = call.getString("body");
        if (to == null || body == null || !body.startsWith(PREFIX)) { call.reject("bad arguments"); return; }
        try {
            SmsManager sm = Build.VERSION.SDK_INT >= 31
                ? getContext().getSystemService(SmsManager.class)
                : SmsManager.getDefault();
            ArrayList<String> parts = sm.divideMessage(body);
            if (parts.size() > 1) sm.sendMultipartTextMessage(to, null, parts, null, null);
            else sm.sendTextMessage(to, null, body, null, null);
            call.resolve();
        } catch (Exception e) {
            call.reject("SMS send failed: " + e.getMessage());
        }
    }
}
