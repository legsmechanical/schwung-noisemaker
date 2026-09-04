/* Off-device checks for the SLOT STATE round trip (get/set_param "state").
 *
 *   g++ -O1 -std=c++14 -fpermissive -Wno-write-strings \
 *       -Isrc/dsp -Isrc/dsp/Engine tests/state_test.cpp src/dsp/Engine/Lfo.cpp \
 *       -o build/state_test && ./build/state_test [scratch_dir]
 *
 * (scripts/build.sh does NOT build tests -- run the line above by hand.)
 *
 * WHY THIS FILE EXISTS. laurentcommuter, Discord 2026-08-29: "settings are
 * saved correctly if i'm using factory presets, but as long as i'm using my own
 * imported presets, it fails", later traced by him to the desktop plugin's
 * TRANSP knob. Both halves of that turned out to be real and neither was
 * findable by reading -- the importer, the obvious suspect, was exonerated by
 * measurement (it agrees with the off-device generator on all 256 factory
 * presets, every parameter).
 *
 * The two real causes, each pinned by a section below:
 *
 *   1. TRANSPOSE was never IN the state. PARAMS covers 83 of the engine's 92
 *      slots and transpose is not one of them, so the value was not saved --
 *      only re-derived by re-reading the preset file on restore. Re-derived is
 *      not saved: re-save that file in the desktop plugin, as he did, and the
 *      slot silently changes with it. It is audible, too: getTranspose buckets
 *      to -12 / 0 / +12 / +24 SEMITONES.
 *
 *   2. The bank FOLDER NAME went into the blob unescaped, while the same name
 *      in get_param("bank_list") has always been escaped. A folder with a quote
 *      in it produced a blob that is not JSON. The factory bank writes "" and
 *      can never trip it -- which is exactly the factory-fine/imported-fails
 *      asymmetry in the report.
 *
 * Both assertions were mutation-checked: revert either fix and this file fails.
 */

#include "noisemaker_plugin.cpp"

#include <sys/stat.h>
#include <string>

static const plugin_api_v2_t *API = &g_plugin_api_v2;

static void write_file(const std::string &path, const std::string &body) {
    FILE *f = fopen(path.c_str(), "wb");
    if (!f) { printf("cannot write %s\n", path.c_str()); exit(1); }
    fwrite(body.data(), 1, body.size(), f);
    fclose(f);
}

/* A minimal but REAL .noisemakerpreset: TAL's shape, one <program> element
 * whose attributes are engine-space values. */
static std::string preset_xml(const char *name, const char *transpose) {
    std::string s = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
                    "<tal curprogram=\"0\" version=\"1.7\">\n"
                    "  <programs>\n"
                    "    <program programname=\"";
    s += name;
    s += "\" volume=\"0.5\" filtertype=\"0.0\" cutoff=\"0.8\" resonance=\"0.2\"";
    s += " osc1volume=\"0.8\" osc2volume=\"0.0\" oscmastertune=\"0.5\"";
    s += " transpose=\""; s += transpose; s += "\"";
    s += " />\n  </programs>\n  <splinePoints/>\n</tal>\n";
    return s;
}

static std::string get(void *inst, const char *key) {
    char buf[65536] = {0};
    int n = API->get_param(inst, key, buf, (int)sizeof(buf));
    if (n <= 0) return std::string();
    return std::string(buf);
}

static int fails = 0;
static void ok(bool c, const std::string &what) {
    printf("%s  %s\n", c ? "ok  " : "FAIL", what.c_str());
    if (!c) fails++;
}

/* The engine's own reading of transpose, in SEMITONES — the thing a user hears.
 * AudioUtils::getTranspose: (int)(v*3.00001) -> -12 / 0 / +12 / +24. */
static float semitones(nm_instance_t *inst) {
    AudioUtils au;
    return au.getTranspose(inst->eng[TRANSPOSE]);
}


/* ================================================================= 2 ==
 * A BANK FOLDER NAME IS USER DATA, AND THE BLOB MUST SURVIVE IT.
 */
static bool json_wellformed(const std::string &s) {
    bool in = false; int depth = 0;
    for (size_t i = 0; i < s.size(); i++) {
        char c = s[i];
        if (in) {
            if (c == '\\') { i++; continue; }
            if (c == '"') in = false;
            continue;
        }
        if (c == '"') in = true;
        else if (c == '{') depth++;
        else if (c == '}') { if (--depth < 0) return false; }
    }
    return !in && depth == 0;
}

static void bank_name_checks(const std::string &root) {
    std::string presets = root + "/presets";
    const char *names[] = { "Plain Bank", "Laurent\"s TAL", "TAL \\ imports" };
    for (int k = 0; k < 3; k++) {
        std::string d = presets + "/" + names[k];
        mkdir(d.c_str(), 0755);
        write_file(d + "/p.noisemakerpreset", preset_xml("P", "0.7"));
    }
    for (int k = 0; k < 3; k++) {
        void *a = API->create_instance(root.c_str(), NULL);
        nm_instance_t *ia = (nm_instance_t *)a;
        int want = -1;
        for (int i = 0; i < ia->bank_count; i++)
            if (strcmp(ia->banks[i].name, names[k]) == 0) want = i;
        if (want < 0) { ok(false, std::string("bank found: ") + names[k]); continue; }
        char v[16]; snprintf(v, sizeof(v), "%d", want);
        API->set_param(a, "bank_index", v);
        API->set_param(a, "preset", "0");
        API->set_param(a, "cutoff", "37");
        std::string st = get(a, "state");
        ok(json_wellformed(st), std::string("the blob is JSON for folder [") + names[k] + "]");

        void *b = API->create_instance(root.c_str(), NULL);
        nm_instance_t *ib = (nm_instance_t *)b;
        API->set_param(b, "state", st.c_str());
        ok(ib->cur_bank == ia->cur_bank,
           std::string("the bank came back for [") + names[k] + "]");
        ok(get(b, "cutoff") == "37",
           std::string("the edit came back for [") + names[k] + "]");
        API->destroy_instance(a); API->destroy_instance(b);
    }
}

int main(int argc, char **argv) {
    std::string root = argc > 1 ? argv[1] : "/tmp/nmtest-module";
    std::string presets = root + "/presets";
    std::string bank = presets + "/My Bank";
    mkdir(root.c_str(), 0755); mkdir(presets.c_str(), 0755); mkdir(bank.c_str(), 0755);

    /* +12 semitones is engine 0.666; neutral (0 semitones) is 0.333. */
    write_file(bank + "/up.noisemakerpreset",   preset_xml("Up An Octave", "0.7"));
    write_file(bank + "/flat.noisemakerpreset", preset_xml("Flat",         "0.333"));

    void *a = API->create_instance(root.c_str(), NULL);
    if (!a) { printf("FAIL: no instance\n"); return 1; }
    nm_instance_t *ia = (nm_instance_t *)a;

    /* Pick the imported bank by name, the way the UI does. */
    std::string banks = get(a, "bank_list");
    printf("\nbank_list: %s\n", banks.c_str());
    int want = -1;
    for (int i = 0; i < ia->bank_count; i++)
        if (strcmp(ia->banks[i].name, "My Bank") == 0) want = i;
    ok(want > 0, "the imported bank is visible");
    if (want < 0) return 1;

    char v[16]; snprintf(v, sizeof(v), "%d", want);
    API->set_param(a, "bank_index", v);

    /* Find the preset that carries transpose +12. */
    int upIdx = -1;
    for (int i = 0; i < ia->bank_file_count; i++)
        if (strstr(ia->bank_files[i], "up.")) upIdx = i;
    ok(upIdx >= 0, "the transposed preset is in the bank");
    snprintf(v, sizeof(v), "%d", upIdx);
    API->set_param(a, "preset", v);

    printf("\nloaded: preset=%d bank=%d name=%s\n",
           ia->cur_preset, ia->cur_bank, get(a, "preset_name").c_str());
    printf("transpose: engine %.4f -> %+.0f semitones\n", ia->eng[TRANSPOSE], semitones(ia));
    ok(semitones(ia) == 12.0f, "the preset loads +12 semitones, as the file says");

    /* A user edit, so we can tell a restored state from a fresh preset load. */
    API->set_param(a, "cutoff", "42");

    std::string state = get(a, "state");
    printf("\nstate blob (%zu bytes):\n%s\n", state.size(), state.substr(0, 400).c_str());
    ok(state.find("\"transpose\"") != std::string::npos
       || state.find("\"transp\"") != std::string::npos,
       "the state blob carries transpose at all");

    /* ---- the round trip: a fresh instance, restored from that blob ---- */
    void *b = API->create_instance(root.c_str(), NULL);
    nm_instance_t *ib = (nm_instance_t *)b;
    API->set_param(b, "state", state.c_str());

    printf("\nrestored: preset=%d bank=%d name=%s\n",
           ib->cur_preset, ib->cur_bank, get(b, "preset_name").c_str());
    printf("transpose: engine %.4f -> %+.0f semitones\n", ib->eng[TRANSPOSE], semitones(ib));

    ok(ib->cur_bank == ia->cur_bank, "the bank came back");
    ok(ib->cur_preset == ia->cur_preset, "the preset came back");
    ok(get(b, "cutoff") == get(a, "cutoff"),
       "the user's edit came back (cutoff " + get(b, "cutoff") + " vs " + get(a, "cutoff") + ")");
    ok(semitones(ib) == semitones(ia),
       "TRANSPOSE came back: restored " + std::to_string(semitones(ib))
       + " vs saved " + std::to_string(semitones(ia)));

    /* ---- the reported scenario: the preset FILE changes under a saved slot ----
     *
     * laurentcommuter re-saved the preset in the desktop plugin with TRANSP back
     * at its initial setting. If the slot only ever re-derives transpose by
     * re-reading the file, his saved sound silently follows the file. It must
     * not: a saved slot keeps the sound it was saved with. */
    write_file(bank + "/up.noisemakerpreset", preset_xml("Up An Octave", "0.5"));  /* now neutral */
    void *c = API->create_instance(root.c_str(), NULL);
    nm_instance_t *ic = (nm_instance_t *)c;
    API->set_param(c, "state", state.c_str());
    printf("\nafter the preset file was re-saved as neutral:\n");
    printf("transpose: engine %.4f -> %+.0f semitones\n", ic->eng[TRANSPOSE], semitones(ic));
    ok(semitones(ic) == 12.0f,
       "the SAVED slot keeps +12 even though the file now says 0 (got "
       + std::to_string(semitones(ic)) + ")");

    /* And a blob from before this fix must still load. */
    std::string oldblob = state;
    size_t t = oldblob.find(",\"transpose\":");
    if (t != std::string::npos) {
        size_t e = oldblob.find(',', t + 1);
        oldblob.erase(t, e - t);
    }
    void *d = API->create_instance(root.c_str(), NULL);
    nm_instance_t *id = (nm_instance_t *)d;
    API->set_param(d, "state", oldblob.c_str());
    ok(id->cur_preset == ia->cur_preset && get(d, "cutoff") == get(a, "cutoff"),
       "a blob written BEFORE this fix still restores (preset + edits)");

    bank_name_checks(root);

    printf("\n%s\n", fails ? "FAILURES ABOVE" : "all checks passed");
    return fails ? 1 : 0;
}
