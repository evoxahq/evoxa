/*
 * EVOXA 10.0 — Semantic UI Element Grounding & Matching
 * Adapted with MIT attribution from Freefall live/resolve.py (Copyright (c) 2026 Freefall contributors).
 */
package ai.evoxa.app.computeruse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Grounds semantic target queries ("the WhatsApp search bar", "second result", "Send button")
 * to exact live Accessibility UI nodes before falling back to vision coordinates.
 */
public final class EvoxaElementMatcher {

    public static final class MatchCandidate {
        public final EvoxaUIHierarchyInspector.UiNodeSnapshot node;
        public final int score;
        public final String reason;

        MatchCandidate(EvoxaUIHierarchyInspector.UiNodeSnapshot node, int score, String reason) {
            this.node = node;
            this.score = score;
            this.reason = reason;
        }
    }

    public static final class MatchResult {
        public boolean found = false;
        public boolean ambiguous = false;
        public EvoxaUIHierarchyInspector.UiNodeSnapshot best = null;
        public List<MatchCandidate> topCandidates = new ArrayList<>();
        public String diagnostic = "";

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("found", found);
                o.put("ambiguous", ambiguous);
                o.put("diagnostic", diagnostic);
                if (best != null) o.put("best", best.toJson());
                JSONArray arr = new JSONArray();
                for (int i = 0; i < topCandidates.size() && i < 5; i++) {
                    JSONObject c = new JSONObject();
                    c.put("score", topCandidates.get(i).score);
                    c.put("reason", topCandidates.get(i).reason);
                    c.put("element", topCandidates.get(i).node.toJson());
                    arr.put(c);
                }
                o.put("candidates", arr);
            } catch (Exception ignored) { }
            return o;
        }
    }

    private static final Set<String> STOP_WORDS = new HashSet<>(Arrays.asList(
            "the", "a", "an", "on", "in", "of", "to", "at", "for", "please",
            "that", "this", "it", "one", "item", "element", "named", "called",
            "labeled", "with", "click", "tap", "press", "open", "focus", "page", "screen"
    ));

    private static final Map<String, Integer> ORDINALS = new HashMap<>();
    static {
        ORDINALS.put("first", 1); ORDINALS.put("1st", 1);
        ORDINALS.put("second", 2); ORDINALS.put("2nd", 2);
        ORDINALS.put("third", 3); ORDINALS.put("3rd", 3);
        ORDINALS.put("fourth", 4); ORDINALS.put("4th", 4);
        ORDINALS.put("fifth", 5); ORDINALS.put("5th", 5);
        ORDINALS.put("last", -1);
    }

    private EvoxaElementMatcher() { }

    public static MatchResult findBest(
            EvoxaUIHierarchyInspector.ScreenSnapshot screen,
            String targetQuery,
            boolean requireEditable,
            boolean requireClickable) {

        MatchResult res = new MatchResult();
        if (screen == null || screen.elements == null || screen.elements.isEmpty()) {
            res.diagnostic = "No visible UI elements captured on screen.";
            return res;
        }
        String raw = EvoxaRedactor.cleanPrintable(targetQuery == null ? "" : targetQuery);
        if (raw.isEmpty()) {
            res.diagnostic = "Empty target query.";
            return res;
        }

        // Direct #N ref match
        if (raw.startsWith("#") && raw.substring(1).matches("\\d+")) {
            int id = Integer.parseInt(raw.substring(1));
            EvoxaUIHierarchyInspector.UiNodeSnapshot exact = screen.findByElementId(id);
            if (exact != null) {
                res.found = true;
                res.best = exact;
                res.topCandidates.add(new MatchCandidate(exact, 1000, "exact #id ref"));
                res.diagnostic = "Matched element #" + id;
                return res;
            }
        }

        String lowQuery = raw.toLowerCase(Locale.ROOT);
        boolean wantsSearchBar = lowQuery.contains("search bar") || lowQuery.contains("search field")
                || lowQuery.contains("search box") || lowQuery.contains("search input") || lowQuery.equals("search");
        // Semantic icon/tab intent (queries often name icons by shape, not label)
        final boolean wantsOverflow = lowQuery.contains("three dot") || lowQuery.contains("3 dot")
                || lowQuery.contains("overflow") || lowQuery.contains("kebab")
                || lowQuery.contains("more options") || lowQuery.contains("more menu")
                || lowQuery.contains("dots icon") || lowQuery.contains("dot icon");
        final boolean wantsVideoCall = lowQuery.contains("video call");
        final boolean wantsVoiceCall = !wantsVideoCall
                && (lowQuery.contains("voice call") || lowQuery.contains("audio call")
                    || lowQuery.contains("call button") || lowQuery.equals("call") || lowQuery.contains("call icon"));
        final boolean wantsTabWord = lowQuery.contains("tab") || lowQuery.contains("bottom nav");
        final boolean posTopRight = lowQuery.contains("top right") || lowQuery.contains("top-right")
                || wantsOverflow;
        final boolean posTopLeft = lowQuery.contains("top left") || lowQuery.contains("top-left");
        final boolean posBottom = lowQuery.contains("bottom") || wantsTabWord;
        boolean wantsField = requireEditable || wantsSearchBar || lowQuery.contains("field")
                || lowQuery.contains("input") || lowQuery.contains("box") || lowQuery.contains("composer");
        boolean wantsButton = lowQuery.contains("button") || lowQuery.contains("icon") || lowQuery.contains("tab");

        int ordinal = 0;
        List<String> tokens = new ArrayList<>();
        String[] parts = lowQuery.replaceAll("[^a-z0-9_]+", " ").trim().split("\\s+");
        for (int i = 0; i < parts.length; i++) {
            String tok = parts[i];
            if (tok.isEmpty()) continue;
            if (ORDINALS.containsKey(tok)) {
                ordinal = ORDINALS.get(tok);
                continue;
            }
            if (STOP_WORDS.contains(tok)) continue;
            if (tok.equals("button") || tok.equals("bar") || tok.equals("field") || tok.equals("box")
                    || tok.equals("input") || tok.equals("icon")) {
                continue;
            }
            tokens.add(tok);
        }

        // Apply active app hints if query is generic like "search"
        EvoxaAppKnowledge.AppHint appHint = EvoxaAppKnowledge.forPackage(screen.foregroundPackage);
        List<String> appSearchIds = new ArrayList<>();
        if (appHint != null && wantsSearchBar) {
            appSearchIds.addAll(Arrays.asList(appHint.searchFieldLabels));
            appSearchIds.addAll(Arrays.asList(appHint.searchTriggerLabels));
        }

        List<MatchCandidate> candidates = new ArrayList<>();
        for (int i = 0; i < screen.elements.size(); i++) {
            EvoxaUIHierarchyInspector.UiNodeSnapshot n = screen.elements.get(i);
            if (!n.visible || !n.enabled) continue;
            // Never tap our own overlay/windows when acting on another app
            // (the floating pill's ✕/End nodes otherwise win cross/close queries).
            if ("ai.evoxa.app".equals(n.packageName)
                    && !"ai.evoxa.app".equals(screen.foregroundPackage)) continue;
            if (requireEditable && !n.editable) continue;
            if (requireClickable && !n.clickable && !n.editable) continue;

            int score = 0;
            List<String> reasons = new ArrayList<>();

            String txt = n.text.toLowerCase(Locale.ROOT);
            String desc = n.contentDesc.toLowerCase(Locale.ROOT);
            String hint = n.hint.toLowerCase(Locale.ROOT);
            String sid = n.shortId().toLowerCase(Locale.ROOT);
            String role = n.role.toLowerCase(Locale.ROOT);
            String combined = (txt + " " + desc + " " + hint + " " + sid).trim();

            if (!tokens.isEmpty()) {
                String cleanTarget = join(tokens, " ");
                if (txt.equals(cleanTarget) || desc.equals(cleanTarget) || hint.equals(cleanTarget) || sid.equals(cleanTarget)) {
                    score += 120;
                    reasons.add("exact");
                }
                int tokenHits = 0;
                for (int t = 0; t < tokens.size(); t++) {
                    String tk = tokens.get(t);
                    if (txt.contains(tk)) { score += 35; tokenHits++; }
                    else if (desc.contains(tk)) { score += 30; tokenHits++; }
                    else if (hint.contains(tk)) { score += 28; tokenHits++; }
                    else if (sid.contains(tk)) { score += 25; tokenHits++; }
                }
                if (tokenHits == 0 && !(wantsSearchBar && (role.contains("search") || n.editable))) {
                    continue;
                }
                if (tokenHits == tokens.size()) {
                    score += 25;
                    reasons.add("all-tokens");
                }
            }

            if (wantsField && n.editable) {
                score += 45;
                reasons.add("editable");
            }
            if (wantsSearchBar && (role.equals("searchfield") || combined.contains("search"))) {
                score += 40;
                reasons.add("search-role");
            }
            if (wantsButton && (role.equals("button") || role.equals("tab") || n.clickable)) {
                score += 25;
                reasons.add("button-role");
            }
            // Editable fields (search bars) must never win a non-editing tap.
            if (n.editable && !wantsField) {
                score -= 70;
                reasons.add("editable-penalty");
            }
            // Close/cross icons: the spoken word rarely matches the label verbatim
            // (nodes say Close/Dismiss/Cancel or carry a glyph/resource-id only).
            if (tokens.contains("cross") || tokens.contains("close") || tokens.contains("dismiss")) {
                if (desc.equals("close") || txt.equals("close") || desc.equals("dismiss") || txt.equals("dismiss")
                        || desc.equals("cancel") || txt.equals("cancel")) {
                    score += 110;
                    reasons.add("close-synonym-exact");
                } else if (combined.contains("✕") || combined.contains("×") || combined.contains("close") || combined.contains("dismiss")) {
                    score += 70;
                    reasons.add("close-synonym");
                }
            }
            if (tokens.contains("cancel") && !(desc.equals("cancel") || txt.equals("cancel"))) {
                if (combined.contains("cancel")) { score += 60; reasons.add("cancel-synonym"); }
            }
            // Icon semantics: overflow/kebab menu lives in the top-right corner.
            if (wantsOverflow) {
                String bothLow = combined;
                if (desc.equals("more options") || txt.equals("more options")) { score += 120; reasons.add("overflow-exact"); }
                else if (bothLow.contains("more options")) { score += 80; reasons.add("overflow-desc"); }
                else if (bothLow.contains("overflow")) { score += 70; reasons.add("overflow-label"); }
                else if (desc.equals("more") || txt.equals("more")) { score += 60; reasons.add("more-label"); }
                else if (bothLow.contains("menu")) { score += 30; reasons.add("menu-label"); }
            }
            // Call buttons: voice vs video are different icons side by side.
            if (wantsVoiceCall) {
                if (desc.contains("voice call") || txt.contains("voice call")) { score += 90; reasons.add("voice-call"); }
                else if (desc.contains("video call") || txt.contains("video call")) { score -= 70; reasons.add("video-call-excluded"); }
                else if (desc.equals("call") || txt.equals("call")) { score += 70; reasons.add("call-exact"); }
            }
            if (wantsVideoCall) {
                if (desc.contains("video call") || txt.contains("video call")) { score += 90; reasons.add("video-call"); }
            }
            // Bottom-tab words (chats/updates/calls/status/communities/you):
            // exact label in the bottom bar beats everything else.
            boolean tabWordQuery = tokens.size() == 1 && (tokens.get(0).equals("chats")
                    || tokens.get(0).equals("chat") || tokens.get(0).equals("updates")
                    || tokens.get(0).equals("calls") || tokens.get(0).equals("call")
                    || tokens.get(0).equals("communities") || tokens.get(0).equals("status")
                    || tokens.get(0).equals("you"));
            if (wantsTabWord || tabWordQuery) {
                if (n.normTop >= 720) { score += 50; reasons.add("bottom-region"); }
                if ("tab".equals(role)) { score += 30; reasons.add("tab-role"); }
                if (tabWordQuery && !n.clickable && !n.editable) score += 5;
            }
            // Explicit position cues from the query ("top right corner" etc).
            int cx = n.normCenterX;
            int cy = n.normCenterY;
            if (posTopRight) {
                if (cx >= 620 && cy <= 240) { score += 45; reasons.add("top-right"); }
                else if (cx < 500 || cy > 350) { score -= 45; reasons.add("not-top-right"); }
            }
            if (posTopLeft) {
                if (cx <= 380 && cy <= 240) { score += 45; reasons.add("top-left"); }
                else if (cx > 500) { score -= 45; reasons.add("not-top-left"); }
            }
            if (posBottom && !wantsTabWord && !tabWordQuery) {
                if (cy >= 720) { score += 35; reasons.add("bottom-region"); }
            }
            if (requireEditable && n.editable && n.focused) {
                score += 30;
                reasons.add("focused");
            }
            for (int h = 0; h < appSearchIds.size(); h++) {
                String ah = appSearchIds.get(h).toLowerCase(Locale.ROOT);
                if (!ah.isEmpty() && combined.contains(ah)) {
                    score += 55;
                    reasons.add("app-hint");
                    break;
                }
            }

            // Layer boost (dialog/menu sits in front of background UI)
            if (!"window".equals(n.layer)) {
                score += 20;
                reasons.add("layer:" + n.layer);
            }
            if (n.clickable || n.editable) score += 10;

            if (score > 20) {
                candidates.add(new MatchCandidate(n, score, join(reasons, "+")));
            }
        }

        if (candidates.isEmpty()) {
            List<MatchCandidate> categoryPicks = pickCategoryOrdinal(screen, tokens, ordinal);
            if (categoryPicks != null && !categoryPicks.isEmpty()) {
                res.found = true;
                res.best = categoryPicks.get(0).node;
                res.topCandidates = categoryPicks;
                res.diagnostic = "Ordinal category -> #" + res.best.elementId + " (" + res.best.labelOrDesc() + ")"
                        + (categoryPicks.size() > 1 ? " (+" + (categoryPicks.size() - 1) + " ranked alternatives)" : "");
                return res;
            }
            res.diagnostic = "No UI element matched \"" + raw + "\" in " + screen.foregroundPackage;
            return res;
        }

        Collections.sort(candidates, new Comparator<MatchCandidate>() {
            @Override
            public int compare(MatchCandidate a, MatchCandidate b) {
                return b.score - a.score;
            }
        });

        // Ordinal handling ("second result", "last") among top tier candidates if specified
        if (ordinal != 0 && candidates.size() > 1) {
            int topScore = candidates.get(0).score;
            List<MatchCandidate> sameTier = new ArrayList<>();
            for (int i = 0; i < candidates.size(); i++) {
                if (topScore - candidates.get(i).score <= 35) sameTier.add(candidates.get(i));
            }
            Collections.sort(sameTier, new Comparator<MatchCandidate>() {
                @Override
                public int compare(MatchCandidate a, MatchCandidate b) {
                    int rowA = a.node.top / 80;
                    int rowB = b.node.top / 80;
                    if (rowA != rowB) return rowA - rowB;
                    return a.node.left - b.node.left;
                }
            });
            int idx = ordinal < 0 ? sameTier.size() - 1 : Math.min(sameTier.size() - 1, ordinal - 1);
            res.found = true;
            res.best = sameTier.get(idx).node;
            res.topCandidates = sameTier;
            res.diagnostic = "Selected ordinal #" + ordinal + " -> #" + res.best.elementId;
            return res;
        }

        res.topCandidates = candidates;
        res.found = true;
        res.best = candidates.get(0).node;
        if (candidates.size() >= 2 && (candidates.get(0).score - candidates.get(1).score) <= 5
                && !candidates.get(0).node.labelOrDesc().equals(candidates.get(1).node.labelOrDesc())) {
            res.ambiguous = true;
            res.diagnostic = "Multiple close UI matches found for \"" + raw + "\"";
        } else {
            res.diagnostic = "Matched #" + res.best.elementId + " (" + res.best.labelOrDesc() + ") score=" + candidates.get(0).score;
        }
        return res;
    }

    private static boolean isCategoryOrdinalQuery(List<String> tokens) {
        if (tokens == null || tokens.isEmpty()) return true;
        for (String tk : tokens) {
            switch (tk) {
                case "profile": case "result": case "item": case "video": case "show":
                case "movie": case "title": case "photo": case "image": case "person":
                case "account": case "channel":
                    break;
                default:
                    return false;
            }
        }
        return true;
    }

    /** Ordinal category tiles ("first profile" -> the first name tile, not "Add profile").
     *  Returns the ordinal pick plus the next reading-order tiles so a failed,
     *  unverified tap can retry the following alternative. */
    private static List<MatchCandidate> pickCategoryOrdinal(
            EvoxaUIHierarchyInspector.ScreenSnapshot screen, List<String> tokens, int ordinal) {
        if (ordinal == 0 || !isCategoryOrdinalQuery(tokens)) return null;
        List<EvoxaUIHierarchyInspector.UiNodeSnapshot> tiles = new ArrayList<>();
        for (int i = 0; i < screen.elements.size(); i++) {
            EvoxaUIHierarchyInspector.UiNodeSnapshot n = screen.elements.get(i);
            if (!n.visible || !n.enabled || n.editable) continue;
            if ("ai.evoxa.app".equals(n.packageName)
                    && !"ai.evoxa.app".equals(screen.foregroundPackage)) continue;
            String lbl = n.labelOrDesc() == null ? "" : n.labelOrDesc().trim().toLowerCase(java.util.Locale.ROOT);
            if (lbl.isEmpty() || lbl.length() > 40) continue;
            if (lbl.startsWith("add") || lbl.startsWith("edit") || lbl.startsWith("search")
                    || lbl.contains("close") || lbl.equals("cancel") || lbl.contains("more options")
                    || lbl.endsWith("?")) continue;
            tiles.add(n);
        }
        if (tiles.size() > 3) {
            List<EvoxaUIHierarchyInspector.UiNodeSnapshot> below = new ArrayList<>();
            for (EvoxaUIHierarchyInspector.UiNodeSnapshot n : tiles) {
                if (n.normTop >= 150) below.add(n);
            }
            if (below.size() >= 3) tiles = below;
        }
        if (tiles.isEmpty()) return null;
        Collections.sort(tiles, new Comparator<EvoxaUIHierarchyInspector.UiNodeSnapshot>() {
            @Override
            public int compare(EvoxaUIHierarchyInspector.UiNodeSnapshot a,
                               EvoxaUIHierarchyInspector.UiNodeSnapshot b) {
                int rowA = a.top / 80;
                int rowB = b.top / 80;
                if (rowA != rowB) return rowA - rowB;
                return a.left - b.left;
            }
        });
        int idx = ordinal < 0 ? tiles.size() - 1 : Math.min(tiles.size() - 1, ordinal - 1);
        List<MatchCandidate> picks = new ArrayList<>();
        for (int k = idx; k < Math.min(tiles.size(), idx + 3); k++) {
            picks.add(new MatchCandidate(tiles.get(k), 500 - (k - idx) * 10, "ordinal-category-" + (k + 1)));
        }
        return picks;
    }

    private static String join(List<String> list, String sep) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < list.size(); i++) {
            if (i > 0) sb.append(sep);
            sb.append(list.get(i));
        }
        return sb.toString();
    }
}
