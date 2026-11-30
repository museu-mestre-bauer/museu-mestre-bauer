package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestInventoryPersistenceAndHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "acervo.json")
	db, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	put := func(revision int, item record, header bool) *httptest.ResponseRecorder {
		t.Helper()
		payload, err := json.Marshal(change{Revision: revision, Record: item})
		if err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest(http.MethodPut, "/api/acervo", bytes.NewReader(payload))
		if header {
			request.Header.Set("X-Acervo", "1")
		}
		response := httptest.NewRecorder()
		db.api(response, request)
		return response
	}
	expect := func(response *httptest.ResponseRecorder, code int) {
		t.Helper()
		if response.Code != code {
			t.Fatalf("status = %d, esperado %d: %s", response.Code, code, response.Body)
		}
	}

	id := "7ad7b6ec-c4e5-49a4-b938-86c28676ce78"
	item := record{"id": id, "tombo": "MB-001", "titulo": "Exemplo", "categoria": "Documentos", "localizacao": "Reserva", "situacao": "Em reserva"}
	expect(put(0, item, false), http.StatusForbidden)
	expect(put(0, item, true), http.StatusOK)
	duplicate := record{"id": "b5cb6b97-9cc4-48b1-b7a5-6dfe846d0c2d", "tombo": "mb-001", "titulo": "Duplicado", "categoria": "Documentos"}
	expect(put(1, duplicate, true), http.StatusConflict)
	item["localizacao"] = "Sala 1"
	item["situacao"] = "Em exposição"
	expect(put(0, item, true), http.StatusConflict)
	expect(put(1, item, true), http.StatusOK)

	reloaded, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	reloaded.api(response, httptest.NewRequest(http.MethodGet, "/api/acervo", nil))
	expect(response, http.StatusOK)
	var state inventory
	if err := json.Unmarshal(response.Body.Bytes(), &state); err != nil {
		t.Fatal(err)
	}
	if state.Revision != 2 || len(state.Records) != 1 || state.Records[0]["localizacao"] != "Sala 1" {
		t.Fatalf("estado persistido incorreto: %+v", state)
	}
	events := state.History[id]
	if len(events) != 2 || !strings.Contains(events[1].Summary, "Reserva → Sala 1") {
		t.Fatalf("histórico incorreto: %+v", events)
	}
}

func TestCoverReturnsOnlyFirstPhoto(t *testing.T) {
	const firstPhoto = "data:image/png;base64,Zmlyc3Q="
	const secondPhoto = "data:image/png;base64,c2Vjb25k"
	db := &store{state: inventory{Records: []record{
		{"id": "with-photo", "fotos": `["` + firstPhoto + `","` + secondPhoto + `"]`},
		{"id": "without-photo", "fotos": "[]"},
	}}}
	read := func(query string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		db.api(response, httptest.NewRequest(http.MethodGet, "/api/acervo?"+query, nil))
		return response
	}
	cover := read("capa=with-photo")
	if cover.Code != http.StatusOK || cover.Header().Get("Content-Type") != "image/png" || cover.Body.String() != "first" {
		t.Fatalf("capa inesperada: status %d, corpo %q", cover.Code, cover.Body.String())
	}
	if empty := read("capa=without-photo"); empty.Code != http.StatusNoContent {
		t.Fatalf("ficha sem fotografia: status %d", empty.Code)
	}
	if photos := read("fotos=with-photo"); photos.Code != http.StatusOK || !strings.Contains(photos.Body.String(), secondPhoto) {
		t.Fatalf("a rota de fotos deixou de retornar todas as imagens: %s", photos.Body)
	}
}
