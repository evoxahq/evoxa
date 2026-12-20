package ai.evoxa.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Verified catalog of downloadable 4-bit GGUF local models for EVOXA 8.5.
 * Every artifact size, SHA-256 checksum, URL, and license below was checked
 * against the Hugging Face model repository metadata before inclusion.
 */
public final class ModelCatalog {

    public static final class Entry {
        public final String id;
        public final String name;
        public final String developer;
        public final String parameterLabel;
        public final String quantization;
        public final String format;
        public final String runtime;
        public final String ramCategory;
        public final int minRamMb;
        public final int recommendedRamMb;
        public final long sizeBytes;
        public final String estimatedRange;
        public final String sha256;
        public final String url;
        public final int defaultCtx;
        public final int maxCtx;
        public final String licenseName;
        public final boolean requiresLicenseNotice;
        public final String licenseSummary;
        public final boolean gated;
        public final boolean supportsTools;
        public final boolean supportsVision;
        public final boolean supportsAudio;
        public final String capabilitiesSummary;
        public final String promptTemplateHint;

        public Entry(
                String id, String name, String developer, String parameterLabel,
                String quantization, String format, String runtime,
                String ramCategory, int minRamMb, int recommendedRamMb,
                long sizeBytes, String estimatedRange, String sha256, String url,
                int defaultCtx, int maxCtx,
                String licenseName, boolean requiresLicenseNotice, String licenseSummary,
                boolean gated, boolean supportsTools, boolean supportsVision, boolean supportsAudio,
                String capabilitiesSummary, String promptTemplateHint
        ) {
            this.id = id;
            this.name = name;
            this.developer = developer;
            this.parameterLabel = parameterLabel;
            this.quantization = quantization;
            this.format = format;
            this.runtime = runtime;
            this.ramCategory = ramCategory;
            this.minRamMb = minRamMb;
            this.recommendedRamMb = recommendedRamMb;
            this.sizeBytes = sizeBytes;
            this.estimatedRange = estimatedRange;
            this.sha256 = sha256;
            this.url = url;
            this.defaultCtx = defaultCtx;
            this.maxCtx = maxCtx;
            this.licenseName = licenseName;
            this.requiresLicenseNotice = requiresLicenseNotice;
            this.licenseSummary = licenseSummary;
            this.gated = gated;
            this.supportsTools = supportsTools;
            this.supportsVision = supportsVision;
            this.supportsAudio = supportsAudio;
            this.capabilitiesSummary = capabilitiesSummary;
            this.promptTemplateHint = promptTemplateHint;
        }

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("id", id);
                o.put("name", name);
                o.put("developer", developer);
                o.put("parameterLabel", parameterLabel);
                o.put("quantization", quantization);
                o.put("format", format);
                o.put("runtime", runtime);
                o.put("ramCategory", ramCategory);
                o.put("minRamMb", minRamMb);
                o.put("recommendedRamMb", recommendedRamMb);
                o.put("sizeBytes", sizeBytes);
                o.put("estimatedRange", estimatedRange);
                o.put("sha256", sha256);
                o.put("url", url);
                o.put("defaultCtx", defaultCtx);
                o.put("maxCtx", maxCtx);
                o.put("licenseName", licenseName);
                o.put("requiresLicenseNotice", requiresLicenseNotice);
                o.put("licenseSummary", licenseSummary);
                o.put("gated", gated);
                o.put("supportsTools", supportsTools);
                o.put("supportsVision", supportsVision);
                o.put("supportsAudio", supportsAudio);
                o.put("capabilitiesSummary", capabilitiesSummary);
            } catch (Exception ignored) { }
            return o;
        }
    }

    private static final List<Entry> CATALOG;
    private static final Map<String, Entry> BY_ID;

    static {
        List<Entry> list = new ArrayList<>();

        // 4 GB RAM — Entry-level devices
        list.add(new Entry(
                "qwen35-0.8b-q4",
                "Qwen3.5 0.8B",
                "Alibaba Qwen",
                "0.8B",
                "Q4_K_M (4-bit)",
                "GGUF",
                "llama.cpp",
                "4 GB RAM · Entry-level",
                3200,
                4096,
                532_517_120L,
                "500–600 MB",
                "bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517",
                "https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/main/Qwen3.5-0.8B-Q4_K_M.gguf",
                2048,
                4096,
                "Apache-2.0",
                true,
                "Licensed under Apache License 2.0. Runs offline on-device with no API key.",
                false,
                false,
                false,
                false,
                "Fast everyday answers, short explanations & lightweight offline chat.",
                "chatml"
        ));

        list.add(new Entry(
                "gemma3-1b-q4",
                "Gemma 3 1B",
                "Google (Unsloth GGUF)",
                "1B",
                "Q4_0 (4-bit)",
                "GGUF",
                "llama.cpp",
                "4 GB RAM · Entry-level",
                3400,
                4096,
                721_918_496L,
                "~688 MiB actual (500–600 MB est.)",
                "27ee88e03be02e9ba73def9a819d570d8ad73716e50769e87f374ae394b0276e",
                "https://huggingface.co/unsloth/gemma-3-1b-it-GGUF/resolve/main/gemma-3-1b-it-Q4_0.gguf",
                2048,
                4096,
                "Gemma Terms of Use",
                true,
                "Use is governed by Google Gemma Terms of Use (ai.google.dev/gemma/terms). Ungated Q4_0 GGUF artifact (~688.5 MiB).",
                false,
                false,
                false,
                false,
                "Fast responses, simple Q&A, short summaries & basic writing; close heavy background apps on 4 GB phones.",
                "gemma"
        ));

        // 6 GB RAM — Balanced devices
        list.add(new Entry(
                "smollm2-1.7b-q4",
                "SmolLM2 1.7B",
                "HuggingFaceTB (Bartowski GGUF)",
                "1.7B",
                "Q4_K_M (4-bit)",
                "GGUF",
                "llama.cpp",
                "6 GB RAM · Balanced",
                4800,
                6144,
                1_055_609_824L,
                "1.0–1.4 GB",
                "77665ea4815999596525c636fbeb56ba8b080b46ae85efef4f0d986a139834d7",
                "https://huggingface.co/bartowski/SmolLM2-1.7B-Instruct-GGUF/resolve/main/SmolLM2-1.7B-Instruct-Q4_K_M.gguf",
                4096,
                8192,
                "Apache-2.0",
                true,
                "Licensed under Apache License 2.0 by HuggingFaceTB.",
                false,
                true,
                false,
                false,
                "Everyday conversation, writing assistance, summarization & lightweight reasoning.",
                "chatml"
        ));

        list.add(new Entry(
                "qwen35-2b-q4",
                "Qwen3.5 2B",
                "Alibaba Qwen",
                "2B",
                "Q4_K_M (4-bit)",
                "GGUF",
                "llama.cpp",
                "6 GB RAM · Balanced",
                5000,
                6144,
                1_280_835_840L,
                "1.1–1.4 GB",
                "aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223",
                "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf",
                4096,
                8192,
                "Apache-2.0",
                true,
                "Licensed under Apache License 2.0. Supports structured Web Intelligence synthesis.",
                false,
                true,
                false,
                false,
                "Balanced reasoning, drafting, multi-turn chat, light coding & Web Intelligence research synthesis.",
                "chatml"
        ));

        // 8 GB+ RAM — Advanced devices
        list.add(new Entry(
                "qwen35-4b-q4",
                "Qwen3.5 4B",
                "Alibaba Qwen",
                "4B",
                "Q4_0 (4-bit)",
                "GGUF",
                "llama.cpp",
                "8 GB+ RAM · Advanced",
                6800,
                8192,
                2_583_221_408L,
                "2.0–2.6 GB",
                "298fcb5fe7a77ccc79745ae24751560c5ac56874caff4bb39b1f2055bd72b8bb",
                "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_0.gguf",
                4096,
                8192,
                "Apache-2.0",
                true,
                "Licensed under Apache License 2.0. Text GGUF build; multimodal vision/audio encoders are not included in this single-file GGUF.",
                false,
                true,
                false,
                false,
                "Strong small-model reasoning, coding, complex drafting, long context & structured tool workflows.",
                "chatml"
        ));

        list.add(new Entry(
                "gemma4-e2b-q4",
                "Gemma 4 E2B",
                "Google (Unsloth GGUF)",
                "E2B (Effective 2B)",
                "IQ4_XS (4-bit)",
                "GGUF",
                "llama.cpp",
                "8 GB+ RAM · Advanced",
                7000,
                8192,
                2_983_944_288L,
                "~2.78 GiB actual (E2B has >2B total params)",
                "c149620926221669c4941ae6dac259953cc729c48e4a4edb69e9807b782fd1e3",
                "https://huggingface.co/unsloth/gemma-4-E2B-it-GGUF/resolve/main/gemma-4-E2B-it-IQ4_XS.gguf",
                4096,
                8192,
                "Apache-2.0",
                true,
                "Gemma 4 E2B licensed under Apache 2.0. Note: E2B denotes effective parameters, so GGUF IQ4_XS is 2.78 GiB; this GGUF build runs text & tools on llama.cpp (multimodal LiteRT-LM vision/audio not active in GGUF).",
                false,
                true,
                false,
                false,
                "Advanced on-device reasoning, multi-turn quality & tool-use orchestration.",
                "gemma"
        ));

        CATALOG = Collections.unmodifiableList(list);
        Map<String, Entry> map = new LinkedHashMap<>();
        for (Entry e : list) map.put(e.id, e);
        BY_ID = Collections.unmodifiableMap(map);
    }

    private ModelCatalog() { }

    public static List<Entry> all() {
        return CATALOG;
    }

    public static Entry find(String id) {
        if (id == null) return null;
        return BY_ID.get(id);
    }

    public static Entry defaultForRam(int totalRamMb) {
        if (totalRamMb >= 7500) return find("qwen35-4b-q4");
        if (totalRamMb >= 5400) return find("qwen35-2b-q4");
        return find("qwen35-0.8b-q4");
    }

    public static JSONArray toJsonArray() {
        JSONArray arr = new JSONArray();
        for (Entry e : CATALOG) arr.put(e.toJson());
        return arr;
    }
}
