/*
 * EVOXA 10.0 — Structured UI Hierarchy Inspector
 * Adapted with MIT attribution from Freefall elements.py (Copyright (c) 2026 Freefall contributors).
 */
package ai.evoxa.app.computeruse;

import android.graphics.Rect;
import android.os.Build;
import android.text.InputType;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

/**
 * Extracts a structured, compact, privacy-masked representation of the active Android screen
 * from AccessibilityWindowInfo / AccessibilityNodeInfo trees (and synthetic node lists in tests).
 */
public final class EvoxaUIHierarchyInspector {

    public static final int MAX_ELEMENTS = 160;
    public static final int MAX_TEXT_CHARS = 180;

    public static final class UiNodeSnapshot {
        public int elementId; // 1-based #N table id
        public String resourceId = "";
        public String role = "";
        public String className = "";
        public String packageName = "";
        public String text = "";
        public String contentDesc = "";
        public String hint = "";
        public String layer = "window"; // dialog | menu | sheet | window
        public int left, top, right, bottom;
        public int normLeft, normTop, normRight, normBottom;
        public int normCenterX, normCenterY;
        public boolean visible = true;
        public boolean enabled = true;
        public boolean clickable = false;
        public boolean editable = false;
        public boolean scrollable = false;
        public boolean focused = false;
        public boolean selected = false;
        public boolean checked = false;
        public boolean password = false;
        public boolean showingHint = false;
        public AccessibilityNodeInfo liveNode = null; // transient, never serialized

        public int width() { return Math.max(0, right - left); }
        public int height() { return Math.max(0, bottom - top); }
        public int centerX() { return left + width() / 2; }
        public int centerY() { return top + height() / 2; }

        public String labelOrDesc() {
            if (!text.isEmpty()) return text;
            if (!contentDesc.isEmpty()) return contentDesc;
            if (!hint.isEmpty()) return hint;
            return shortId();
        }

        public String shortId() {
            int slash = resourceId.lastIndexOf('/');
            return slash >= 0 && slash + 1 < resourceId.length()
                    ? resourceId.substring(slash + 1)
                    : resourceId;
        }

        public String combinedLabel() {
            return (text + " " + contentDesc + " " + hint + " " + shortId()).trim();
        }

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("id", elementId);
                o.put("ref", "#" + elementId);
                o.put("role", role);
                o.put("className", className);
                if (!resourceId.isEmpty()) o.put("resourceId", resourceId);
                if (!packageName.isEmpty()) o.put("packageName", packageName);
                o.put("text", password ? "[REDACTED_PASSWORD]" : text);
                if (!contentDesc.isEmpty()) o.put("contentDesc", contentDesc);
                if (!hint.isEmpty()) o.put("hint", hint);
                o.put("layer", layer);
                JSONArray b = new JSONArray();
                b.put(left); b.put(top); b.put(right); b.put(bottom);
                o.put("bounds", b);
                JSONArray nb = new JSONArray();
                nb.put(normLeft); nb.put(normTop); nb.put(normRight); nb.put(normBottom);
                o.put("normBounds", nb);
                o.put("cx", centerX());
                o.put("cy", centerY());
                o.put("ncx", normCenterX);
                o.put("ncy", normCenterY);
                o.put("visible", visible);
                o.put("enabled", enabled);
                o.put("clickable", clickable);
                o.put("editable", editable);
                o.put("scrollable", scrollable);
                o.put("focused", focused);
                o.put("selected", selected);
                o.put("checked", checked);
                o.put("password", password);
                o.put("showingHint", showingHint);
            } catch (Exception ignored) { }
            return o;
        }
    }

    public static final class ScreenSnapshot {
        public long timestampMs = System.currentTimeMillis();
        public int screenWidthPx = 1080;
        public int screenHeightPx = 2400;
        public String foregroundPackage = "";
        public String windowTitle = "";
        public boolean windowObscured = false;
        public boolean hasDialogOrSheet = false;
        public boolean hasProfilePicker = false;
        public boolean hasLoadingSpinner = false;
        public boolean hasPromoOverlay = false;
        public boolean blockedByAuthOrDrm = false;
        public String focusedElementRef = "";
        public String focusedFieldText = "";
        public String screenHash = "";
        public List<UiNodeSnapshot> elements = new ArrayList<>();
        public List<Rect> secureRects = new ArrayList<>();
        public List<String> warnings = new ArrayList<>();

        public UiNodeSnapshot findByElementId(int id) {
            for (int i = 0; i < elements.size(); i++) {
                if (elements.get(i).elementId == id) return elements.get(i);
            }
            return null;
        }

        public JSONObject toJson(int maxElements) {
            JSONObject o = new JSONObject();
            try {
                o.put("timestampMs", timestampMs);
                o.put("screenWidthPx", screenWidthPx);
                o.put("screenHeightPx", screenHeightPx);
                o.put("foregroundPackage", foregroundPackage);
                o.put("windowTitle", windowTitle);
                o.put("windowObscured", windowObscured);
                o.put("hasDialogOrSheet", hasDialogOrSheet);
                o.put("hasProfilePicker", hasProfilePicker);
                o.put("hasLoadingSpinner", hasLoadingSpinner);
                o.put("focusedElementRef", focusedElementRef);
                o.put("focusedFieldText", focusedFieldText);
                o.put("screenHash", screenHash);
                o.put("elementCount", elements.size());

                JSONArray arr = new JSONArray();
                int cap = Math.min(elements.size(), Math.max(1, maxElements));
                for (int i = 0; i < cap; i++) {
                    arr.put(elements.get(i).toJson());
                }
                o.put("elements", arr);
                if (!warnings.isEmpty()) {
                    JSONArray w = new JSONArray();
                    for (int i = 0; i < warnings.size(); i++) w.put(warnings.get(i));
                    o.put("warnings", w);
                }
            } catch (Exception ignored) { }
            return o;
        }

        /** Concise deterministic table summary suitable for LLM grounding prompts. */
        public String toCompactPromptTable() {
            StringBuilder sb = new StringBuilder();
            sb.append("Package: ").append(foregroundPackage.isEmpty() ? "unknown" : foregroundPackage);
            if (!windowTitle.isEmpty()) sb.append(" | Window: ").append(windowTitle);
            sb.append(" | Screen: ").append(screenWidthPx).append('x').append(screenHeightPx);
            if (hasProfilePicker) sb.append(" | [PROFILE_PICKER_DETECTED]");
            if (hasDialogOrSheet) sb.append(" | [DIALOG_ACTIVE]");
            if (hasLoadingSpinner) sb.append(" | [LOADING_SPINNER]");
            if (!focusedElementRef.isEmpty()) {
                sb.append(" | Focused: ").append(focusedElementRef);
                if (!focusedFieldText.isEmpty()) sb.append("=\"").append(focusedFieldText).append('"');
            }
            sb.append('\n');

            int shown = Math.min(elements.size(), 90);
            for (int i = 0; i < shown; i++) {
                UiNodeSnapshot n = elements.get(i);
                sb.append('#').append(n.elementId)
                        .append(' ').append(n.role);
                if (!"window".equals(n.layer)) sb.append('[').append(n.layer).append(']');
                String lbl = n.password ? "[REDACTED_PASSWORD]" : EvoxaSafetyGuard.sanitizeScreenObservation(n.text);
                String desc = EvoxaSafetyGuard.sanitizeScreenObservation(n.contentDesc);
                String hint = EvoxaSafetyGuard.sanitizeScreenObservation(n.hint);
                if (!lbl.isEmpty()) sb.append(" text=\"").append(cap(lbl, 60)).append('"');
                if (!desc.isEmpty() && !desc.equals(lbl)) sb.append(" desc=\"").append(cap(desc, 50)).append('"');
                if (!hint.isEmpty() && !hint.equals(lbl)) sb.append(" hint=\"").append(cap(hint, 40)).append('"');
                String sid = n.shortId();
                if (!sid.isEmpty()) sb.append(" id=").append(sid);
                sb.append(" @(").append(n.normCenterX).append(',').append(n.normCenterY).append(')');
                if (n.editable) sb.append(" [edit]");
                else if (n.clickable) sb.append(" [click]");
                if (n.scrollable) sb.append(" [scroll]");
                if (n.focused) sb.append(" [focus]");
                sb.append('\n');
            }
            return sb.toString();
        }
    }

    private EvoxaUIHierarchyInspector() { }

    public static ScreenSnapshot captureFromWindows(
            List<AccessibilityWindowInfo> windows,
            AccessibilityNodeInfo activeRoot,
            int screenW,
            int screenH) {

        ScreenSnapshot snap = new ScreenSnapshot();
        snap.screenWidthPx = Math.max(1, screenW);
        snap.screenHeightPx = Math.max(1, screenH);

        List<AccessibilityNodeInfo> orderedRoots = new ArrayList<>();
        List<String> rootLayers = new ArrayList<>();
        List<String> rootTitles = new ArrayList<>();

        if (windows != null && !windows.isEmpty()) {
            // Sort highest layer / active windows first (Freefall dialog-first rule)
            List<AccessibilityWindowInfo> copy = new ArrayList<>(windows);
            Collections.sort(copy, new Comparator<AccessibilityWindowInfo>() {
                @Override
                public int compare(AccessibilityWindowInfo a, AccessibilityWindowInfo b) {
                    int pa = a.isActive() ? 100 : 0;
                    int pb = b.isActive() ? 100 : 0;
                    pa += a.getLayer();
                    pb += b.getLayer();
                    return pb - pa;
                }
            });
            for (int i = 0; i < copy.size() && orderedRoots.size() < 6; i++) {
                AccessibilityWindowInfo w = copy.get(i);
                try {
                    AccessibilityNodeInfo r = w.getRoot();
                    if (r == null) continue;
                    String pkg = r.getPackageName() != null ? r.getPackageName().toString() : "";
                    // Skip EVOXA's own floating overlay window from target app hierarchy
                    if ("ai.evoxa.app".equals(pkg) && w.getType() == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY) {
                        continue;
                    }
                    orderedRoots.add(r);
                    String lyr = w.getType() == AccessibilityWindowInfo.TYPE_APPLICATION ? "window" : "dialog";
                    rootLayers.add(lyr);
                    CharSequence wt = Build.VERSION.SDK_INT >= 24 ? w.getTitle() : null;
                    rootTitles.add(wt != null ? wt.toString() : "");
                    if (snap.foregroundPackage.isEmpty() && !pkg.isEmpty()
                            && !pkg.equals("com.android.systemui")
                            && !pkg.equals("com.google.android.inputmethod.latin")) {
                        snap.foregroundPackage = pkg;
                        if (wt != null) snap.windowTitle = wt.toString();
                    }
                } catch (Exception ignored) { }
            }
        }

        if (orderedRoots.isEmpty() && activeRoot != null) {
            orderedRoots.add(activeRoot);
            rootLayers.add("window");
            rootTitles.add("");
            if (activeRoot.getPackageName() != null) {
                snap.foregroundPackage = activeRoot.getPackageName().toString();
            }
        }

        List<UiNodeSnapshot> rawNodes = new ArrayList<>();
        for (int i = 0; i < orderedRoots.size(); i++) {
            String layer = rootLayers.get(i);
            collectNodes(orderedRoots.get(i), layer, 0, snap, rawNodes);
        }
        return finalizeSnapshot(snap, rawNodes);
    }

    /** Public finalizer shared with unit test synthetic node builders. */
    public static ScreenSnapshot finalizeSnapshot(ScreenSnapshot snap, List<UiNodeSnapshot> rawNodes) {
        if (snap == null) snap = new ScreenSnapshot();
        List<UiNodeSnapshot> filtered = new ArrayList<>();
        StringBuilder hashInput = new StringBuilder();
        hashInput.append(snap.foregroundPackage).append('|').append(snap.windowTitle).append('|');

        StringBuilder screenAllText = new StringBuilder();
        for (int i = 0; i < rawNodes.size() && filtered.size() < MAX_ELEMENTS; i++) {
            UiNodeSnapshot n = rawNodes.get(i);
            if (n == null || !n.visible) continue;
            if (n.width() <= 0 || n.height() <= 0) continue;

            boolean hasContent = !n.text.isEmpty() || !n.contentDesc.isEmpty() || !n.hint.isEmpty()
                    || n.clickable || n.editable || n.scrollable || n.focused || !n.shortId().isEmpty();
            if (!hasContent) continue;

            // Clip/filter outside display bounds
            if (n.centerX() < -20 || n.centerY() < -20
                    || n.centerX() > snap.screenWidthPx + 20 || n.centerY() > snap.screenHeightPx + 20) {
                continue;
            }

            n.normLeft = ComputerUseProtocol.pxToNorm(n.left, snap.screenWidthPx);
            n.normTop = ComputerUseProtocol.pxToNorm(n.top, snap.screenHeightPx);
            n.normRight = ComputerUseProtocol.pxToNorm(n.right, snap.screenWidthPx);
            n.normBottom = ComputerUseProtocol.pxToNorm(n.bottom, snap.screenHeightPx);
            n.normCenterX = ComputerUseProtocol.pxToNorm(n.centerX(), snap.screenWidthPx);
            n.normCenterY = ComputerUseProtocol.pxToNorm(n.centerY(), snap.screenHeightPx);

            if (n.password) {
                n.text = "[REDACTED_PASSWORD]";
                snap.secureRects.add(new Rect(n.left, n.top, n.right, n.bottom));
            }
            if ("dialog".equals(n.layer) || "sheet".equals(n.layer)) {
                snap.hasDialogOrSheet = true;
            }

            filtered.add(n);
            screenAllText.append(n.text).append(' ').append(n.contentDesc).append(' ');
            hashInput.append(n.role).append(':').append(n.password ? "*" : n.text).append(':')
                    .append(n.shortId()).append(':').append(n.normCenterX).append(',').append(n.normCenterY).append(';');
        }

        // Prioritize dialog/sheet/menu nodes at the top before renumbering 1..N
        Collections.sort(filtered, new Comparator<UiNodeSnapshot>() {
            @Override
            public int compare(UiNodeSnapshot a, UiNodeSnapshot b) {
                int la = layerRank(a.layer);
                int lb = layerRank(b.layer);
                if (la != lb) return lb - la;
                if (a.top != b.top) return a.top - b.top;
                return a.left - b.left;
            }
        });

        for (int i = 0; i < filtered.size(); i++) {
            UiNodeSnapshot n = filtered.get(i);
            n.elementId = i + 1;
            if (n.focused && n.editable && snap.focusedElementRef.isEmpty()) {
                snap.focusedElementRef = "#" + n.elementId;
                snap.focusedFieldText = n.password ? "[REDACTED_PASSWORD]" : n.text;
            }
        }

        String allLow = screenAllText.toString().toLowerCase(Locale.ROOT);
        if (allLow.contains("who's watching") || allLow.contains("whos watching")
                || allLow.contains("choose profile") || allLow.contains("select profile")
                || allLow.contains("switch profile") || allLow.contains("add profile")) {
            snap.hasProfilePicker = true;
        }
        if (allLow.contains("subscribe now") || allLow.contains("start free trial")
                || allLow.contains("enter otp") || allLow.contains("verify phone")
                || allLow.contains("sign in to continue") || allLow.contains("upgrade to premium")) {
            snap.blockedByAuthOrDrm = true;
        } else if (snap.hasDialogOrSheet && (allLow.contains("not now") || allLow.contains("skip") || allLow.contains("later"))) {
            snap.hasPromoOverlay = true;
        }
        if (EvoxaSafetyGuard.containsPromptInjection(allLow)) {
            snap.warnings.add("Untrusted prompt-injection pattern detected on screen and quarantined.");
        }

        snap.elements = filtered;
        snap.screenHash = Integer.toHexString(hashInput.toString().hashCode()) + "_" + filtered.size();
        return snap;
    }

    private static void collectNodes(AccessibilityNodeInfo node, String layer, int depth,
                                     ScreenSnapshot snap, List<UiNodeSnapshot> out) {
        if (node == null || depth > 32 || out.size() >= MAX_ELEMENTS * 2) return;
        try {
            if (node.isEditable() || node.isFocused()) {
                try { node.refresh(); } catch (Exception ignored) { }
            }
            if (!node.isVisibleToUser()) return;
            Rect r = new Rect();
            node.getBoundsInScreen(r);
            String cls = node.getClassName() != null ? node.getClassName().toString() : "";
            String lowCls = cls.toLowerCase(Locale.ROOT);

            if (lowCls.contains("progressbar")) {
                snap.hasLoadingSpinner = true;
            }

            UiNodeSnapshot item = new UiNodeSnapshot();
            item.liveNode = node;
            item.className = shortClass(cls);
            item.packageName = node.getPackageName() != null ? node.getPackageName().toString() : "";
            if (snap.foregroundPackage.isEmpty() && !item.packageName.isEmpty()
                    && !"com.android.systemui".equals(item.packageName)) {
                snap.foregroundPackage = item.packageName;
            }
            item.resourceId = node.getViewIdResourceName() != null ? node.getViewIdResourceName() : "";
            item.showingHint = Build.VERSION.SDK_INT >= 26 && node.isShowingHintText();
            String rawText = cap(EvoxaRedactor.cleanPrintable(cs(node.getText())), MAX_TEXT_CHARS);
            item.contentDesc = cap(EvoxaRedactor.cleanPrintable(cs(node.getContentDescription())), MAX_TEXT_CHARS);
            if (Build.VERSION.SDK_INT >= 26) {
                item.hint = cap(EvoxaRedactor.cleanPrintable(cs(node.getHintText())), MAX_TEXT_CHARS);
            }
            // Critical Android fix: when EditText shows placeholder hint via getText(), NEVER treat it as typed text!
            if (item.showingHint) {
                if (item.hint.isEmpty()) item.hint = rawText;
                item.text = "";
            } else {
                item.text = rawText;
            }
            item.left = r.left; item.top = r.top; item.right = r.right; item.bottom = r.bottom;
            item.enabled = node.isEnabled();
            item.clickable = node.isClickable() || hasClickableAncestor(node);
            item.editable = node.isEditable() || lowCls.endsWith("edittext");
            item.scrollable = node.isScrollable();
            item.focused = node.isFocused();
            item.selected = node.isSelected();
            item.checked = node.isChecked();
            item.password = node.isPassword() || isPasswordInputType(node.getInputType());
            item.layer = inferLayer(layer, lowCls, item.resourceId);
            item.role = inferRole(item);

            out.add(item);

            int count = node.getChildCount();
            for (int i = 0; i < count && out.size() < MAX_ELEMENTS * 2; i++) {
                collectNodes(node.getChild(i), item.layer, depth + 1, snap, out);
            }
        } catch (Exception ignored) { }
    }

    private static boolean isPasswordInputType(int it) {
        int variation = it & InputType.TYPE_MASK_VARIATION;
        int cls = it & InputType.TYPE_MASK_CLASS;
        return (cls == InputType.TYPE_CLASS_TEXT &&
                (variation == InputType.TYPE_TEXT_VARIATION_PASSWORD
                        || variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                        || variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD))
                || (cls == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD);
    }

    private static boolean hasClickableAncestor(AccessibilityNodeInfo n) {
        try {
            AccessibilityNodeInfo p = n.getParent();
            for (int i = 0; p != null && i < 3; i++) {
                if (p.isClickable()) return true;
                p = p.getParent();
            }
        } catch (Exception ignored) { }
        return false;
    }

    private static String inferLayer(String base, String cls, String id) {
        String low = (cls + " " + id).toLowerCase(Locale.ROOT);
        if (low.contains("dialog") || low.contains("alert")) return "dialog";
        if (low.contains("bottomsheet") || low.contains("sheet")) return "sheet";
        if (low.contains("popup") || low.contains("menu") || low.contains("dropdown")) return "menu";
        return base == null ? "window" : base;
    }

    private static String inferRole(UiNodeSnapshot n) {
        String combined = (n.className + " " + n.shortId() + " " + n.hint + " " + n.contentDesc).toLowerCase(Locale.ROOT);
        if (n.editable) {
            if (combined.contains("search")) return "SearchField";
            return "TextField";
        }
        if (combined.contains("checkbox")) return "CheckBox";
        if (combined.contains("switch")) return "Switch";
        if (combined.contains("radiobutton")) return "RadioButton";
        if (n.scrollable || combined.contains("recyclerview") || combined.contains("scrollview")) return "ScrollContainer";
        if (combined.contains("tab")) return "Tab";
        if (n.clickable && (combined.contains("button") || combined.contains("btn") || combined.contains("fab") || combined.contains("menuitem"))) {
            return "Button";
        }
        if (n.clickable) return "ClickableItem";
        if (combined.contains("image")) return "Image";
        return "Text";
    }

    private static int layerRank(String layer) {
        if ("dialog".equals(layer)) return 3;
        if ("sheet".equals(layer)) return 2;
        if ("menu".equals(layer)) return 1;
        return 0;
    }

    private static String shortClass(String cls) {
        if (cls == null) return "";
        int dot = cls.lastIndexOf('.');
        return dot >= 0 && dot + 1 < cls.length() ? cls.substring(dot + 1) : cls;
    }

    private static String cs(CharSequence c) {
        return c == null ? "" : c.toString();
    }

    private static String cap(String s, int max) {
        if (s == null) return "";
        return s.length() > max ? s.substring(0, max) : s;
    }
}
