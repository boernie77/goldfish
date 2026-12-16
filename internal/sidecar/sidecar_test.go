package sidecar

import "testing"

func TestEncodeDecode(t *testing.T) {
	video := "/media/a/Film.mkv"
	subs := Match(video, []string{"Film.de.srt", "Film.en.vtt", "Anderer.de.srt", "Film.mkv"})
	if len(subs) != 2 {
		t.Fatalf("erwartet 2 Treffer, bekommen %d", len(subs))
	}
	raw := Encode(video, subs)

	// Ordner verschoben, Name gleich: Stand bleibt gültig, Pfade folgen mit.
	got, ok := Decode("/media/b/Film.mkv", raw)
	if !ok || len(got) != 2 || got[0].Path != "/media/b/Film.de.srt" || got[0].Language != "deu" {
		t.Fatalf("Decode nach Verschieben: ok=%v %+v", ok, got)
	}
	// Umbenannt oder nie erfasst: neu suchen.
	if _, ok := Decode("/media/a/Neu.mkv", raw); ok {
		t.Fatal("umbenanntes Video darf den alten Stand nicht nutzen")
	}
	if _, ok := Decode(video, ""); ok {
		t.Fatal("leerer Wert gilt als nicht erfasst")
	}
	// Erfasst, aber keine Untertitel: gültiger Stand.
	if got, ok := Decode(video, Encode(video, nil)); !ok || len(got) != 0 {
		t.Fatalf("leerer Stand: ok=%v %+v", ok, got)
	}
}
