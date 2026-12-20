/*
 * EVOXA 10.1 — App-Scoped Semantic Workflow Knowledge
 * Adapted with MIT attribution from Freefall app_notes.py (Copyright (c) 2026 Freefall contributors).
 */
package ai.evoxa.app.computeruse;

import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Provides semantic UI workflow guidance scoped strictly to the live target package.
 * Never relies on hardcoded pixel coordinates and never alters or relaxes safety checks.
 */
public final class EvoxaAppKnowledge {

    public static final class AppHint {
        public final String packageName;
        public final String displayName;
        public final String[] searchTriggerLabels;
        public final String[] searchFieldLabels;
        public final String[] sendButtonLabels;
        public final String guidanceNote;

        AppHint(String pkg, String name, String[] searchTriggers, String[] searchFields,
                String[] sendButtons, String note) {
            this.packageName = pkg;
            this.displayName = name;
            this.searchTriggerLabels = searchTriggers;
            this.searchFieldLabels = searchFields;
            this.sendButtonLabels = sendButtons;
            this.guidanceNote = note;
        }
    }

    private static final Map<String, AppHint> HINTS = new HashMap<>();
    static {
        AppHint wa = new AppHint(
                "com.whatsapp",
                "WhatsApp",
                new String[]{"menuitem_search", "Search", "Ask Meta AI or Search", "search_bar"},
                new String[]{"search_src_text", "search_bar_inner_text", "Search...", "Ask Meta AI or Search", "Search"},
                new String[]{"Send", "com.whatsapp:id/send", "send_btn"},
                "In WhatsApp: tap Search icon/pill ('Search' / 'Ask Meta AI or Search'), wait for EditText expansion and focus, enter query with readback verification, wait for filtered contact/chat list, and require explicit recipient+message confirmation before Send."
        );
        HINTS.put("com.whatsapp", wa);
        HINTS.put("com.whatsapp.w4b", new AppHint(
                "com.whatsapp.w4b", "WhatsApp Business",
                wa.searchTriggerLabels, wa.searchFieldLabels, wa.sendButtonLabels, wa.guidanceNote));

        HINTS.put("in.startv.hotstar", new AppHint(
                "in.startv.hotstar",
                "JioHotstar",
                new String[]{"Search", "Explore", "search_tab", "action_search", "Movies, shows and more"},
                new String[]{"Movies, shows and more", "Search for movies", "search_edit_text", "Search"},
                new String[]{},
                "In JioHotstar: wait past startup splash/preview video, detect 'Who's watching?' profile picker (ask user & resume after choice), tap Search tab then tap 'Movies, shows and more' to open editable search box, focus, enter & verify text, submit, wait for loading spinner, inspect results without auto-playing."
        ));

        HINTS.put("com.google.android.youtube", new AppHint(
                "com.google.android.youtube",
                "YouTube",
                new String[]{"Search", "menu_item_search", "search_button"},
                new String[]{"search_edit_text", "Search YouTube"},
                new String[]{},
                "In YouTube: tap magnifying glass Search button, wait for editable search box, enter query, verify readback, submit and inspect results."
        ));

        HINTS.put("com.google.android.googlequicksearchbox", new AppHint(
                "com.google.android.googlequicksearchbox",
                "Google",
                new String[]{"Search", "search_plate", "search_box"},
                new String[]{"search_box", "url_bar", "Search", "Ask anything"},
                new String[]{},
                "In Google app: tap search plate, verify editable field focuses, type query, verify text, submit."
        ));

        HINTS.put("com.android.settings", new AppHint(
                "com.android.settings",
                "Settings",
                new String[]{"Search settings", "search_action_bar", "Search"},
                new String[]{"search_src_text", "Search settings"},
                new String[]{},
                "In Android Settings: tap 'Search settings', wait for search_src_text EditText, type setting query, verify results."
        ));

        AppHint dialer = new AppHint(
                "com.google.android.dialer",
                "Phone",
                new String[]{"Search contacts & places", "Search", "open_search_bar_text_view"},
                new String[]{"search_view_edit_text", "Search contacts", "Type a name or phone number"},
                new String[]{},
                "In Phone/Contacts: tap Search bar pill to expand EditText, enter contact name, verify results, ask confirmation before placing a call."
        );
        HINTS.put("com.google.android.dialer", dialer);
        HINTS.put("com.google.android.contacts", new AppHint(
                "com.google.android.contacts", "Contacts",
                dialer.searchTriggerLabels, dialer.searchFieldLabels, new String[]{},
                "In Contacts: tap Search contacts pill, wait for editable field, type contact name and read back matching contacts."
        ));

        HINTS.put("com.android.chrome", new AppHint(
                "com.android.chrome",
                "Chrome",
                new String[]{"url_bar", "Search or type URL", "search_box_text"},
                new String[]{"url_bar", "Search or type URL", "omnibox"},
                new String[]{},
                "In Chrome: tap url_bar/search_box_text, focus omnibox, type URL/query, verify readback, submit."
        ));

        HINTS.put("ai.evoxa.testfixture", new AppHint(
                "ai.evoxa.testfixture",
                "EVOXA Computer Use Test Fixture",
                new String[]{"Search", "fixture_search_btn"},
                new String[]{"Search contacts or titles...", "fixture_search_input"},
                new String[]{"Send", "fixture_send_btn"},
                "Deterministic EVOXA Computer Use test fixture screen."
        ));
    }

    private EvoxaAppKnowledge() { }

    public static AppHint forPackage(String pkg) {
        if (pkg == null) return null;
        return HINTS.get(pkg.trim().toLowerCase(Locale.ROOT));
    }

    public static Map<String, AppHint> allHints() {
        return Collections.unmodifiableMap(HINTS);
    }

    public static String guidanceFor(String pkg) {
        AppHint h = forPackage(pkg);
        return h != null ? h.guidanceNote : "";
    }
}
