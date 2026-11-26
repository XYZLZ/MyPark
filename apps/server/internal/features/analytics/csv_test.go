package analytics

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func writeCSV(t *testing.T, header []string, rows [][]Cell) string {
	t.Helper()
	var buf bytes.Buffer
	if err := WriteCSV(&buf, header, rows); err != nil {
		t.Fatal(err)
	}
	return buf.String()
}

func TestWriteCSV_Format(t *testing.T) {
	loc := lotLoc(t)
	out := writeCSV(t, []string{"a", "b", "c", "d", "e"}, [][]Cell{{
		Text("a,\"b\""), NullableDec(nil, 1), TimeIn(utc("2026-11-23T04:00:00Z"), loc), Dec(150, 1), Int(7),
	}})
	if !strings.HasPrefix(out, "\xEF\xBB\xBF") {
		t.Fatalf("missing BOM: %q", out)
	}
	want := "\xEF\xBB\xBFa,b,c,d,e\r\n" +
		"\"a,\"\"b\"\"\",,2026-11-23T00:00:00-04:00,150.0,7\r\n"
	if out != want {
		t.Errorf("got %q\nwant %q", out, want)
	}
	nd := 2.5
	if got := writeCSV(t, []string{"x"}, [][]Cell{{NullableDec(&nd, 2)}}); got != "\xEF\xBB\xBFx\r\n2.50\r\n" {
		t.Errorf("NullableDec(2.5) = %q", got)
	}
}

func TestWriteCSV_Guard(t *testing.T) {
	cases := []struct {
		name string
		cell Cell
		want string
	}{
		{"equals", Text("=SUM(A1)"), "'=SUM(A1)"},
		{"plus", Text("+1"), "'+1"},
		{"minus", Text("-x"), "'-x"},
		{"at", Text("@x"), "'@x"},
		{"tab", Text("\tx"), "'\tx"},
		{"cr", Text("\rx"), "\"'x\""},
		{"plain", Text("visitor"), "visitor"},
		{"empty", Text(""), ""},
		{"int negative", Int(-1500), "-1500"},
		{"dec negative", Dec(-2.5, 1), "-2.5"},
		{"dop negative", DOP(-1500), "RD$-15.00"},
		{"dop thousands", DOP(150000), "\"RD$1,500.00\""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := writeCSV(t, []string{"x"}, [][]Cell{{c.cell}})
			if want := "\xEF\xBB\xBFx\r\n" + c.want + "\r\n"; got != want {
				t.Errorf("got %q, want %q", got, want)
			}
		})
	}
}

type failWriter struct{ after int }

func (f *failWriter) Write(p []byte) (int, error) {
	if f.after <= 0 {
		return 0, errors.New("boom")
	}
	f.after--
	return len(p), nil
}

func TestWriteCSV_WriteError(t *testing.T) {
	for _, after := range []int{0, 1} {
		if err := WriteCSV(&failWriter{after: after}, []string{"x"}, [][]Cell{{Int(1)}}); err == nil {
			t.Errorf("after=%d: want error", after)
		}
	}
}

func TestFormatDOP(t *testing.T) {
	for cents, want := range map[int64]string{
		0: "RD$0.00", 5: "RD$0.05", 15000: "RD$150.00", 150000: "RD$1,500.00",
		123456789: "RD$1,234,567.89", -1500: "RD$-15.00", -5: "RD$-0.05",
	} {
		if got := FormatDOP(cents); got != want {
			t.Errorf("FormatDOP(%d) = %q, want %q", cents, got, want)
		}
	}
}
