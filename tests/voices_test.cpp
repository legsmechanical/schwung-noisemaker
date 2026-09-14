/* Regression test for the VOICES-writes-reassert-a-crash bug, off device.
 *
 *   g++ -O1 -std=c++14 -fpermissive -Wno-write-strings \
 *       -Isrc/dsp -Isrc/dsp/Engine tests/voices_test.cpp src/dsp/Engine/Lfo.cpp \
 *       -o build/voices_test && ./build/voices_test
 *
 * (Lfo.cpp is required -- it is the engine's only non-header file. scripts/
 * build.sh does NOT build the tests; run the line above by hand.)
 *
 * The bug (device-confirmed 2026-09-14): VoiceManager::setNumberOfVoices()
 * (src/dsp/Engine/VoiceManager.h:88) clears playingNotes WITHOUT releasing
 * the voices. apply_engine's VOICES case used to call setNumberOfVoices() on
 * EVERY write, including a write whose value is unchanged -- which a
 * dAVEBOx SnapMorph turn does on every parameter, every turn. With all six
 * voices busy and playingNotes emptied, the next note-on reaches
 * getNewVoice's oldest-note fallback (VoiceManager.h:233) with an empty
 * list: playingNotes.at(playingNotes.size() - 1) == at((size_t)-1) throws
 * std::out_of_range, which unwinds out of the plugin and ends the Move
 * session.
 *
 * Test A is the CONTROL: it proves the test can see the bug at all by
 * calling the engine's setNumberOfVoices() directly (bypassing the wrapper's
 * guard entirely) with six voices held -- this MUST throw.
 * Test B is the fix: writing "voices" through set_param with its UNCHANGED
 * value, six voices held, must NOT throw (apply_engine now skips the
 * setter entirely when the combo count does not change).
 * Test C is the changed-value case: writing "voices" to a genuinely
 * different count with six voices held must also not throw -- the wrapper
 * releases (setPanic()) before changing the count, same as load_preset.
 */
#include "../src/dsp/noisemaker_plugin.cpp"

#include <cstdio>

static int g_fail = 0;
static void check(bool ok, const char *what) {
    if (!ok) { printf("  FAIL  %s\n", what); g_fail++; }
}

static void note_on(void *inst, int note, int vel) {
    uint8_t msg[3] = { 0x90, (uint8_t)note, (uint8_t)vel };
    v2_on_midi(inst, msg, 3, 0);
}

static void *make_poly6_instance() {
    void *inst = v2_create_instance(NULL, NULL);
    v2_set_param(inst, "voices", "6");
    /* Six distinct held notes -> all six voices busy, isNoteOn true on each. */
    for (int i = 0; i < 6; i++) note_on(inst, 40 + i, 100);
    return inst;
}

static void test_control_bug_reproduces() {
    printf("Test A (control): direct setNumberOfVoices() with 6 held voices must throw\n");
    void *inst = make_poly6_instance();
    nm_instance_t *ni = (nm_instance_t *)inst;

    bool threw = false;
    try {
        /* Bypass the wrapper's guard entirely -- this is exactly what the
         * unconditional `case VOICES: e->setNumberOfVoices(v);` used to do
         * on every write, including a no-op one. */
        ni->synth->setNumberOfVoices(1.0f);   // normalized -> combo 6 (unchanged)
        note_on(inst, 90, 100);               // 7th note-on onto an emptied playingNotes
    } catch (const std::out_of_range &) {
        threw = true;
    }
    check(threw, "unconditional setNumberOfVoices() + a 7th note-on throws (bug reproduced)");
    v2_destroy_instance(inst);
}

static void test_fix_unchanged_value_is_noop() {
    printf("Test B: set_param(\"voices\",\"6\") with an UNCHANGED value, 6 held, must not throw\n");
    void *inst = make_poly6_instance();

    bool threw = false;
    try {
        v2_set_param(inst, "voices", "6");    // same value SnapMorph would re-assert
        note_on(inst, 90, 100);               // 7th note-on
    } catch (const std::out_of_range &) {
        threw = true;
    }
    check(!threw, "re-asserting the same voices value does not throw");
    v2_destroy_instance(inst);
}

static void test_fix_changed_value_releases_first() {
    printf("Test C: set_param(\"voices\",\"3\") with a CHANGED value, 6 held, must not throw\n");
    void *inst = make_poly6_instance();

    bool threw = false;
    try {
        v2_set_param(inst, "voices", "3");    // genuinely changes the combo count
        note_on(inst, 90, 100);               // note-on right after
    } catch (const std::out_of_range &) {
        threw = true;
    }
    check(!threw, "changing voices releases first (setPanic()) and does not throw");
    v2_destroy_instance(inst);
}

int main() {
    test_control_bug_reproduces();
    test_fix_unchanged_value_is_noop();
    test_fix_changed_value_releases_first();
    if (g_fail == 0) { printf("ALL PASS\n"); return 0; }
    printf("%d FAILURE(S)\n", g_fail);
    return 1;
}
