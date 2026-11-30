package main

import (
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"io/fs"
	"log"
	"maps"
	"mime"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
)

//go:embed web/*
var assets embed.FS

type event struct {
	At      string `json:"at"`
	Summary string `json:"summary"`
}

type record map[string]string

type inventory struct {
	Revision int                `json:"revision"`
	Records  []record           `json:"records"`
	History  map[string][]event `json:"history"`
}

type change struct {
	Revision int    `json:"revision"`
	Record   record `json:"record"`
}

type store struct {
	mu    sync.Mutex
	path  string
	state inventory
}

const (
	maxAttachmentBytes = 200_000_000
	maxUpdateBytes     = ((maxAttachmentBytes + 2) / 3 * 4) + 12*1024*1024
)

var labels = map[string]string{
	"tombo": "Tombo", "titulo": "Título", "categoria": "Categoria", "autoria": "Autoria",
	"periodo": "Período", "localizacao": "Localização", "conservacao": "Conservação",
	"situacao": "Situação", "descricao": "Descrição", "origem": "Procedência",
	"ingresso": "Data de ingresso", "material": "Material e técnica", "dimensoes": "Dimensões",
	"aquisicao": "Forma de aquisição", "colecao": "Coleção",
	"thesaurus": "Classificação (Thesaurus)", "local_fabricacao": "Local de fabricação",
	"formato": "Formato", "cor": "Cor", "fornecedor": "De quem?", "fotos": "Imagens",
	"contexto": "História e contexto", "anexo": "Arquivo de referência",
}

func openStore(path string) (*store, error) {
	s := &store{path: path, state: inventory{Records: []record{}, History: map[string][]event{}}}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(data, &s.state); err != nil {
		return nil, err
	}
	if s.state.Records == nil || s.state.History == nil {
		return nil, errors.New("arquivo de acervo inválido")
	}
	return s, nil
}

func (s *store) persist(next inventory) error {
	if err := os.MkdirAll(filepath.Dir(s.path), 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(s.path), ".acervo-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	err = json.NewEncoder(file).Encode(next)
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(file.Name(), s.path); err != nil {
		return err
	}
	s.state = next
	return nil
}

func respond(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(value)
}

func reject(w http.ResponseWriter, status int, message string) {
	respond(w, status, map[string]string{"error": message})
}

func (s *store) listing() inventory {
	result := s.state
	result.Records = slices.Clone(result.Records)
	for i, item := range result.Records {
		if item["fotos"] != "" || item["anexo"] != "" {
			result.Records[i] = maps.Clone(item)
			delete(result.Records[i], "fotos")
			delete(result.Records[i], "anexo")
		}
	}
	return result
}

func validPhotos(value string) bool {
	var photos []string
	if json.Unmarshal([]byte(value), &photos) != nil || photos == nil || len(photos) > 4 {
		return false
	}
	for _, photo := range photos {
		prefix, encoded, ok := strings.Cut(photo, ",")
		if !ok || (prefix != "data:image/jpeg;base64" && prefix != "data:image/png;base64") ||
			len(encoded) > base64.StdEncoding.EncodedLen(2*1024*1024) {
			return false
		}
		config, format, err := image.DecodeConfig(base64.NewDecoder(base64.StdEncoding, strings.NewReader(encoded)))
		if err != nil || config.Width <= 0 || config.Height <= 0 ||
			config.Width > 16000 || config.Height > 16000 || int64(config.Width)*int64(config.Height) > 40_000_000 ||
			prefix != "data:image/"+format+";base64" {
			return false
		}
	}
	return true
}

func (s *store) downloadAttachment(w http.ResponseWriter, id string) {
	s.mu.Lock()
	var name, encoded string
	for _, item := range s.state.Records {
		if item["id"] == id {
			name, encoded = item["anexo_nome"], item["anexo"]
			break
		}
	}
	s.mu.Unlock()
	if encoded == "" || name == "" {
		reject(w, http.StatusNotFound, "Arquivo de referência não encontrado.")
		return
	}
	reader := base64.NewDecoder(base64.StdEncoding, strings.NewReader(encoded))
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	w.Header().Set("Cache-Control", "no-store")
	if _, err := io.Copy(w, reader); err != nil {
		log.Printf("Download do anexo interrompido: %v", err)
	}
}

func (s *store) api(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		if id := r.URL.Query().Get("anexo"); id != "" {
			s.downloadAttachment(w, id)
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		if r.URL.Query().Get("backup") == "1" {
			w.Header().Set("Content-Disposition", `attachment; filename="acervo.json"`)
			respond(w, http.StatusOK, s.state)
			return
		}
		if id := r.URL.Query().Get("capa"); id != "" {
			for _, item := range s.state.Records {
				if item["id"] == id {
					serveCover(w, item["fotos"])
					return
				}
			}
			http.NotFound(w, r)
			return
		}
		if id := r.URL.Query().Get("fotos"); id != "" {
			for _, item := range s.state.Records {
				if item["id"] == id {
					photos := item["fotos"]
					if photos == "" {
						photos = "[]"
					}
					respond(w, http.StatusOK, json.RawMessage(photos))
					return
				}
			}
			reject(w, http.StatusNotFound, "Ficha não encontrada.")
			return
		}
		respond(w, http.StatusOK, s.listing())
	case http.MethodPut:
		s.update(w, r)
	default:
		w.Header().Set("Allow", "GET, PUT")
		reject(w, http.StatusMethodNotAllowed, "Método inválido.")
	}
}

func serveCover(w http.ResponseWriter, raw string) {
	w.Header().Set("Cache-Control", "no-store")
	var photos []string
	if json.Unmarshal([]byte(raw), &photos) != nil || len(photos) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	prefix, encoded, ok := strings.Cut(photos[0], ",")
	if !ok || (prefix != "data:image/jpeg;base64" && prefix != "data:image/png;base64") {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", strings.TrimSuffix(strings.TrimPrefix(prefix, "data:"), ";base64"))
	w.Write(data)
}

func (s *store) update(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Acervo") != "1" {
		reject(w, http.StatusForbidden, "Requisição inválida.")
		return
	}
	var input change
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxUpdateBytes))
	err := decoder.Decode(&input)
	if err == nil {
		err = decoder.Decode(new(any))
	}
	var sizeError *http.MaxBytesError
	if errors.As(err, &sizeError) {
		reject(w, http.StatusRequestEntityTooLarge, "Envio acima do limite. Use um arquivo de referência de até 200 MB.")
		return
	}
	if err != io.EOF || input.Record == nil {
		reject(w, http.StatusBadRequest, "Ficha inválida.")
		return
	}
	item := input.Record
	id := item["id"]
	if len(id) != 36 || strings.ContainsFunc(id, func(c rune) bool {
		return !strings.ContainsRune("0123456789abcdef-", c)
	}) {
		reject(w, http.StatusBadRequest, "Identificador inválido.")
		return
	}
	for key, value := range item {
		if key == "id" || key == "anexo" || key == "anexo_nome" {
			continue
		}
		if key == "fotos" {
			if !validPhotos(value) {
				reject(w, http.StatusBadRequest, "Imagens inválidas. Use até quatro imagens JPEG ou PNG de até 2 MB cada.")
				return
			}
			continue
		}
		if _, valid := labels[key]; !valid || len(value) > 24000 {
			reject(w, http.StatusBadRequest, "Campo da ficha inválido.")
			return
		}
		item[key] = strings.TrimSpace(value)
	}
	encoded, hasAttachment := item["anexo"]
	name, hasName := item["anexo_nome"]
	if hasAttachment != hasName || (encoded == "") != (name == "") {
		reject(w, http.StatusBadRequest, "Informe o nome e o conteúdo do arquivo de referência.")
		return
	}
	if encoded != "" {
		if len(encoded) > base64.StdEncoding.EncodedLen(maxAttachmentBytes) ||
			len(name) > 255 || strings.TrimSpace(name) == "" || name == "." || name == ".." ||
			strings.ContainsAny(name, "/\\:") || strings.ContainsFunc(name, unicode.IsControl) {
			reject(w, http.StatusBadRequest, "Use um nome de arquivo válido e um arquivo de até 200 MB.")
			return
		}
		reader := base64.NewDecoder(base64.StdEncoding, strings.NewReader(encoded))
		size, err := io.Copy(io.Discard, io.LimitReader(reader, maxAttachmentBytes+1))
		if err != nil || size == 0 || size > maxAttachmentBytes {
			reject(w, http.StatusBadRequest, "Arquivo de referência inválido. Use um arquivo de até 200 MB.")
			return
		}
	}
	if item["tombo"] == "" || item["titulo"] == "" {
		reject(w, http.StatusBadRequest, "Preencha o número de identificação e o nome da peça.")
		return
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if input.Revision != s.state.Revision {
		reject(w, http.StatusConflict, "O acervo mudou em outra janela. Copie as alterações e recarregue a página antes de salvar.")
		return
	}
	records := slices.Clone(s.state.Records)
	index := -1
	for i, previous := range records {
		if previous["id"] == id {
			index = i
		} else if strings.EqualFold(previous["tombo"], item["tombo"]) {
			reject(w, http.StatusConflict, "Já existe uma ficha com esse número de identificação.")
			return
		}
	}

	summary := "Ficha cadastrada"
	if index < 0 {
		records = append(records, item)
	} else {
		previous := records[index]
		if _, supplied := item["fotos"]; !supplied && previous["fotos"] != "" {
			item["fotos"] = previous["fotos"]
		}
		if !hasAttachment && previous["anexo"] != "" {
			item["anexo"], item["anexo_nome"] = previous["anexo"], previous["anexo_nome"]
		}
		var changed []string
		for key, name := range labels {
			if previous[key] != item[key] || (key == "anexo" && previous["anexo_nome"] != item["anexo_nome"]) {
				changed = append(changed, name)
			}
		}
		if len(changed) == 0 {
			respond(w, http.StatusOK, s.listing())
			return
		}
		slices.Sort(changed)
		summary = "Campos atualizados: " + strings.Join(changed, ", ")
		if previous["localizacao"] != item["localizacao"] {
			oldPlace, newPlace := previous["localizacao"], item["localizacao"]
			if oldPlace == "" {
				oldPlace = "sem localização"
			}
			if newPlace == "" {
				newPlace = "sem localização"
			}
			summary += ". Movimentação: " + oldPlace + " → " + newPlace
		}
		if previous["situacao"] != item["situacao"] {
			summary += ". Situação: " + previous["situacao"] + " → " + item["situacao"]
		}
		records[index] = item
	}

	history := make(map[string][]event, len(s.state.History)+1)
	for key, entries := range s.state.History {
		history[key] = entries
	}
	history[id] = append(slices.Clone(history[id]), event{At: time.Now().UTC().Format(time.RFC3339), Summary: summary})
	next := inventory{Revision: s.state.Revision + 1, Records: records, History: history}
	if err := s.persist(next); err != nil {
		log.Printf("Falha ao salvar: %v", err)
		reject(w, http.StatusInternalServerError, "Falha ao salvar no disco.")
		return
	}
	respond(w, http.StatusOK, s.listing())
}

func museumLogo(dataPath string) ([]byte, string) {
	for _, name := range []string{"logo.png", "logo.jpg", "logo.jpeg"} {
		file, err := os.Open(filepath.Join(filepath.Dir(dataPath), name))
		if err != nil {
			continue
		}
		data, err := io.ReadAll(io.LimitReader(file, 4*1024*1024+1))
		file.Close()
		mime := http.DetectContentType(data)
		if err == nil && len(data) <= 4*1024*1024 && (mime == "image/png" || mime == "image/jpeg") {
			return data, mime
		}
	}
	return nil, ""
}

func main() {
	hosted := flag.Bool("serve", false, "modo servidor, com autenticação")
	addr := flag.String("listen", "127.0.0.1:18473", "endereço de escuta")
	path := flag.String("data", "", "arquivo de dados do acervo")
	flag.Parse()

	user, password := os.Getenv("ACERVO_USUARIO"), os.Getenv("ACERVO_SENHA")
	if *hosted && (user == "" || password == "" || strings.Contains(user, ":") || strings.ContainsFunc(user, unicode.IsControl)) {
		log.Fatal("Defina ACERVO_USUARIO e ACERVO_SENHA para o modo servidor.")
	}
	host, _, err := net.SplitHostPort(*addr)
	if err != nil {
		log.Fatal(err)
	}
	if !*hosted && host != "127.0.0.1" {
		log.Fatal("O modo local usa 127.0.0.1.")
	}
	if *path == "" {
		dir, err := os.UserConfigDir()
		if err != nil {
			log.Fatal(err)
		}
		*path = filepath.Join(dir, "Museu Mestre Bauer", "acervo.json")
	}
	db, err := openStore(*path)
	if err != nil {
		log.Fatal(err)
	}
	web, err := fs.Sub(assets, "web")
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/acervo", db.api)
	logo, logoType := museumLogo(*path)
	mux.HandleFunc("GET /logo-do-museu", func(w http.ResponseWriter, r *http.Request) {
		if len(logo) == 0 {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", logoType)
		w.Header().Set("Cache-Control", "no-cache")
		w.Write(logo)
	})
	mux.Handle("/", http.FileServer(http.FS(web)))
	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatal(err)
	}
	url := "http://" + listener.Addr().String()
	server := &http.Server{
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Minute, IdleTimeout: 60 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'")
			if *hosted {
				u, p, ok := r.BasicAuth()
				valid := subtle.ConstantTimeCompare([]byte(u), []byte(user)) & subtle.ConstantTimeCompare([]byte(p), []byte(password))
				if !ok || valid != 1 {
					w.Header().Set("WWW-Authenticate", `Basic realm="Museu Mestre Bauer", charset="UTF-8"`)
					http.Error(w, "Acesso restrito", http.StatusUnauthorized)
					return
				}
			} else if r.Host != listener.Addr().String() {
				http.Error(w, "Endereço inválido", http.StatusForbidden)
				return
			}
			mux.ServeHTTP(w, r)
		}),
	}
	fmt.Printf("Museu Mestre Bauer\nEndereço: %s\nArquivo de dados: %s\nPressione Ctrl+C para encerrar.\n", url, *path)
	if !*hosted && runtime.GOOS == "windows" {
		if err := exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", url).Start(); err != nil {
			log.Printf("Abra %s no navegador: %v", url, err)
		}
	}
	log.Fatal(server.Serve(listener))
}
