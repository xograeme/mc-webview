package com.mcwebview;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class SseDeltaTest {
    private static JsonObject parse(String json) {
        return JsonParser.parseString(json).getAsJsonObject();
    }

    @Test
    void returnsEmptyStringForIdenticalPayloadsAndNoChanges() {
        assertEquals("", SseDelta.between("{\"a\":1,\"b\":\"x\"}", "{\"a\":1,\"b\":\"x\"}"));
        assertEquals("", SseDelta.between("{}", "{}"));
        assertEquals("", SseDelta.between(
            "{ \"a\" : 1, \"obj\" : { \"x\" : 1, \"y\" : 2 } }",
            "{\"obj\":{\"y\":2,\"x\":1},\"a\":1}"
        ));
    }

    @Test
    void ignoresUpdatedAtOnlyChanges() {
        assertEquals("", SseDelta.between(
            "{\"a\":1,\"updatedAt\":\"t1\"}",
            "{\"a\":1,\"updatedAt\":\"t2\"}"
        ));
        assertEquals("", SseDelta.between(
            "{\"a\":1}",
            "{\"a\":1,\"updatedAt\":\"t2\"}"
        ));
    }

    @Test
    void includesUpdatedAtWhenAnotherTopLevelKeyChanges() {
        String previous = "{\"a\":1,\"b\":{\"x\":1},\"c\":[1,2],\"updatedAt\":\"t1\"}";
        String current = "{\"a\":2,\"b\":{\"x\":1},\"c\":[1,2],\"updatedAt\":\"t2\"}";
        String delta = SseDelta.between(previous, current);

        assertEquals("{\"a\":2,\"updatedAt\":\"t2\"}", delta);
        JsonObject patch = parse(delta);
        assertEquals(2, patch.size());
        assertEquals(2, patch.get("a").getAsInt());
        assertEquals("t2", patch.get("updatedAt").getAsString());
    }

    @Test
    void replacesWholeArraysAndObjectsWithoutTouchingUnchangedFields() {
        String previous = "{\"list\":[1,2],\"nested\":{\"a\":1},\"stable\":\"long-value\",\"updatedAt\":\"1\"}";
        String current = "{\"list\":[1,2,3],\"nested\":{\"a\":1,\"b\":2},\"stable\":\"long-value\",\"updatedAt\":\"2\"}";
        String delta = SseDelta.between(previous, current);
        JsonObject patch = parse(delta);

        assertTrue(patch.has("list"));
        assertTrue(patch.has("nested"));
        assertTrue(patch.has("updatedAt"));
        assertFalse(patch.has("stable"));
        JsonArray list = patch.getAsJsonArray("list");
        assertEquals(3, list.size());
        assertEquals(3, list.get(2).getAsInt());
        assertEquals(2, patch.getAsJsonObject("nested").get("b").getAsInt());
        assertEquals("2", patch.get("updatedAt").getAsString());
    }

    @Test
    void returnsNullWhenAnyKeyIsRemovedIncludingNullValuedKeys() {
        assertNull(SseDelta.between("{\"a\":1,\"b\":2}", "{\"a\":1}"));
        assertNull(SseDelta.between("{\"a\":null,\"b\":1}", "{\"b\":1}"));
        assertNull(SseDelta.between("{\"a\":1,\"updatedAt\":\"t1\"}", "{\"a\":1}"));
        // Removal takes precedence over an updatedAt-only change.
        assertNull(SseDelta.between("{\"a\":1,\"updatedAt\":\"t1\"}", "{\"updatedAt\":\"t2\"}"));
    }

    @Test
    void distinguishesJsonNullFromMissingKeys() {
        String keep = "\"keep\":\"xxxxxxxxxxxxxxxxxxxx\"";

        String deltaToNumber = SseDelta.between(
            "{" + keep + ",\"value\":null}",
            "{" + keep + ",\"value\":1}"
        );
        assertEquals("{\"value\":1}", deltaToNumber);

        String deltaToNull = SseDelta.between(
            "{" + keep + ",\"value\":1}",
            "{" + keep + ",\"value\":null}"
        );
        JsonObject nullPatch = parse(deltaToNull);
        assertTrue(nullPatch.has("value"));
        assertTrue(nullPatch.get("value").isJsonNull());

        String deltaAddedNull = SseDelta.between(
            "{" + keep + "}",
            "{" + keep + ",\"added\":null}"
        );
        JsonObject addedPatch = parse(deltaAddedNull);
        assertTrue(addedPatch.has("added"));
        assertTrue(addedPatch.get("added").isJsonNull());

        assertEquals("", SseDelta.between(
            "{" + keep + ",\"value\":null}",
            "{" + keep + ",\"value\":null}"
        ));
    }

    @Test
    void returnsNullForMalformedNullOrNonObjectPayloads() {
        assertNull(SseDelta.between(null, "{}"));
        assertNull(SseDelta.between("{}", null));
        assertNull(SseDelta.between(null, null));
        assertNull(SseDelta.between("", "{}"));
        assertNull(SseDelta.between("{}", "   "));
        assertNull(SseDelta.between("{", "{}"));
        assertNull(SseDelta.between("{}", "{\"a\":}"));
        assertNull(SseDelta.between("not json", "{}"));
        assertNull(SseDelta.between("{} trailing", "{}"));
        assertNull(SseDelta.between("[]", "{}"));
        assertNull(SseDelta.between("{}", "[]"));
        assertNull(SseDelta.between("null", "{}"));
        assertNull(SseDelta.between("\"text\"", "{}"));
        assertNull(SseDelta.between("123", "{}"));
        assertNull(SseDelta.between("{\"a\":1}", "{\"a\":1} trailing"));
    }

    @Test
    void returnsNullWhenPatchIsNotSmallerThanFullPayload() {
        assertNull(SseDelta.between("{\"a\":1}", "{\"a\":2}"));
        assertEquals("{\"a\":2}", SseDelta.between("{\"a\":1}", "{ \"a\": 2 }"));
        assertNull(SseDelta.between("{}", "{\"a\":1}"));
        assertEquals("{\"b\":2}", SseDelta.between("{\"a\":1}", "{\"a\":1,\"b\":2}"));
    }

    @Test
    void handlesAddedKeysAndComplexPrimitiveValues() {
        String previous = "{\"keep\":\"long-enough-unchanged-value\",\"flag\":true,\"text\":\"old\",\"n\":1,\"arr\":[1],\"obj\":{\"a\":1}}";
        String current = "{\"keep\":\"long-enough-unchanged-value\",\"flag\":false,\"text\":\"new\",\"n\":2,\"arr\":[1,2],\"obj\":{\"a\":2},\"added\":[true,null]}";
        JsonObject patch = parse(SseDelta.between(previous, current));

        assertFalse(patch.has("keep"));
        assertFalse(patch.get("flag").getAsBoolean());
        assertEquals("new", patch.get("text").getAsString());
        assertEquals(2, patch.get("n").getAsInt());
        assertEquals(2, patch.getAsJsonArray("arr").size());
        assertEquals(2, patch.getAsJsonObject("obj").get("a").getAsInt());
        JsonArray added = patch.getAsJsonArray("added");
        assertTrue(added.get(0).getAsBoolean());
        assertTrue(added.get(1).isJsonNull());
    }

    @Test
    void keyOrderChangesAloneAreNotMeaningful() {
        assertEquals("", SseDelta.between(
            "{\"a\":1,\"b\":{\"x\":1,\"y\":2},\"updatedAt\":\"t1\"}",
            "{\"b\":{\"y\":2,\"x\":1},\"a\":1,\"updatedAt\":\"t2\"}"
        ));
        JsonElement patch = JsonParser.parseString(SseDelta.between(
            "{\"a\":1,\"b\":2,\"updatedAt\":\"t1\"}",
            "{\"b\":3,\"a\":1,\"updatedAt\":\"t2\"}"
        ));
        assertEquals("{\"b\":3,\"updatedAt\":\"t2\"}", patch.toString());
    }
}
