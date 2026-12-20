package ai.evoxa.app.capabilities;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;

/**
 * Module 8 — Clipboard: copy, read and clear. Android 10+ only lets the
 * foreground app (or the default IME) read the clipboard, so an empty
 * background read is reported honestly instead of pretending the
 * clipboard is empty.
 */
public final class ClipboardManagerHelper {

    private ClipboardManagerHelper() { }

    public static CapabilityResult copyToClipboard(Context ctx, String text, String label) {
        String value = text == null ? "" : text;
        String name = label == null || label.trim().isEmpty() ? "Evoxa" : label.trim();
        try {
            ClipboardManager cb = clipboard(ctx);
            if (cb == null) return CapabilityResult.failure("Clipboard is unavailable.");
            cb.setPrimaryClip(ClipData.newPlainText(name, value));
            String spoken = value.length() > 120
                    ? "Copied to the clipboard (" + value.length() + " characters)."
                    : "Copied to the clipboard.";
            return CapabilityResult.success(spoken, CapabilityResult.data(
                    "label", name, "length", value.length(), "text", value));
        } catch (Exception e) {
            return CapabilityResult.failure("Could not copy to the clipboard.");
        }
    }

    public static CapabilityResult readClipboard(Context ctx) {
        try {
            ClipboardManager cb = clipboard(ctx);
            if (cb == null) return CapabilityResult.failure("Clipboard is unavailable.");
            if (!cb.hasPrimaryClip()) {
                return CapabilityResult.success(
                        "The clipboard appears empty. (Android only lets the foreground app read it — "
                                + "if you copied something recently, open Evoxa and ask again.)",
                        CapabilityResult.data("text", "", "empty", true));
            }
            ClipData clip = cb.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) {
                return CapabilityResult.success(
                        "The clipboard appears empty. (Android only lets the foreground app read it — "
                                + "if you copied something recently, open Evoxa and ask again.)",
                        CapabilityResult.data("text", "", "empty", true));
            }
            CharSequence text = clip.getItemAt(0).coerceToText(ctx);
            String value = text == null ? "" : text.toString();
            String spokenText = value.length() > 500 ? value.substring(0, 500) + "..." : value;
            return CapabilityResult.success(
                    value.isEmpty() ? "The clipboard is empty." : "Your clipboard says: " + spokenText,
                    CapabilityResult.data("text", value, "empty", value.isEmpty()));
        } catch (Exception e) {
            return CapabilityResult.failure("Could not read the clipboard: "
                    + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    public static CapabilityResult clearClipboard(Context ctx) {
        try {
            ClipboardManager cb = clipboard(ctx);
            if (cb == null) return CapabilityResult.failure("Clipboard is unavailable.");
            if (Build.VERSION.SDK_INT >= 28) {
                cb.clearPrimaryClip();
            } else {
                cb.setPrimaryClip(ClipData.newPlainText("", ""));
            }
            return CapabilityResult.success("Clipboard cleared.",
                    CapabilityResult.data("cleared", true));
        } catch (Exception e) {
            return CapabilityResult.failure("Could not clear the clipboard.");
        }
    }

    private static ClipboardManager clipboard(Context ctx) {
        return (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
    }
}
