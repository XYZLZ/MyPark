package analytics

import (
	"encoding/csv"
	"io"
	"strconv"
	"strings"
	"time"
)

// Cell is one typed CSV value. Only text cells get the formula guard, so a
// negative number stays a number (A10).
type Cell struct {
	s    string
	text bool
}

// Text is a string cell, guarded against spreadsheet formulas.
func Text(s string) Cell { return Cell{s: s, text: true} }

// Int is an integer cell.
func Int(n int64) Cell { return Cell{s: strconv.FormatInt(n, 10)} }

// Dec is a decimal cell with a fixed number of places.
func Dec(v float64, places int) Cell {
	return Cell{s: strconv.FormatFloat(v, 'f', places, 64)}
}

// NullableDec is a decimal cell that is empty for nil.
func NullableDec(v *float64, places int) Cell {
	if v == nil {
		return Cell{}
	}
	return Dec(*v, places)
}

// TimeIn is an ISO-8601 instant with the offset of loc.
func TimeIn(t time.Time, loc *time.Location) Cell {
	return Cell{s: t.In(loc).Format(time.RFC3339)}
}

// DOP is a formatted money cell. It never starts with a guard character.
func DOP(cents int64) Cell { return Cell{s: FormatDOP(cents)} }

// FormatDOP formats centavos as RD$1,500.00; a negative is RD$-15.00.
func FormatDOP(cents int64) string {
	sign := ""
	abs := uint64(cents)
	if cents < 0 {
		sign = "-"
		abs = -abs
	}
	whole := strconv.FormatUint(abs/100, 10)
	var b strings.Builder
	for i, r := range whole {
		if i > 0 && (len(whole)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(r)
	}
	frac := strconv.FormatUint(abs%100, 10)
	if len(frac) < 2 {
		frac = "0" + frac
	}
	return "RD$" + sign + b.String() + "." + frac
}

// guard prefixes a quote when a text cell could run as a spreadsheet
// formula: = + - @ (M4-25) plus TAB and CR (OWASP, A10).
func guard(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}

// WriteCSV writes a UTF-8 BOM, then the header and rows as RFC 4180 with
// CRLF line ends.
//
// Under UseCRLF encoding/csv drops a lone CR inside a field and does not
// quote TAB, so the guarded "\rx" is written as "'x" and "\tx" as '\tx.
// That is acceptable: every analytics text cell holds a fixed enum (kind,
// credential_kind), never user text. The guard is defense in depth.
func WriteCSV(w io.Writer, header []string, rows [][]Cell) error {
	if _, err := io.WriteString(w, "\xEF\xBB\xBF"); err != nil {
		return err
	}
	cw := csv.NewWriter(w)
	cw.UseCRLF = true
	if err := cw.Write(header); err != nil {
		return err
	}
	rec := make([]string, 0, len(header))
	for _, row := range rows {
		rec = rec[:0]
		for _, c := range row {
			if c.text {
				rec = append(rec, guard(c.s))
			} else {
				rec = append(rec, c.s)
			}
		}
		if err := cw.Write(rec); err != nil {
			return err
		}
	}
	cw.Flush()
	return cw.Error()
}
