# ♟️ Agente de Xadrez — Stockfish 19 Local (0 Tokens • GitHub Pages)

Assistente de xadrez que monitora qualquer aba/janela de jogo em tempo real **100% no navegador**, sem servidor, sem APIs pagas e sem gastar tokens.

## Recursos

- **Motor #1 do mundo local:** **Stockfish 19 WASM** (`stockfish-19-lite-single`, Hash 64 MB) rodando em *Web Worker*, compatível diretamente com **GitHub Pages**.
- **Leitura direta das 64 peças em < 5 ms:** Reconhecedor local (`js/piece-recognizer.js` + `js/piece-templates.js`) com subtração de fundo — identifica cada peça, de quem é o turno, de onde veio e para onde foi, imune a destaques amarelos/verdes e sem lag no navegador. Também inclui o botão **✨ Aprender Peças** para adaptar a outros estilos de tabuleiro.
- **Caminho do xeque-mate mais rápido:** Exibe a sequência forçada de mate assim que detectada, além de **4 níveis reais** (*Leve*, *Moderado*, *Forte* e *Mate Rápido*) e **MultiPV** (1ª, 2ª e 3ª melhores jogadas).
- **Janelinha Flutuante (*Document Picture-in-Picture*):** Fica sempre visível por cima do navegador exibindo apenas o turno, melhor jogada, alternativas e mini-tabuleiro com setas.

## Como publicar no GitHub Pages

1. Faça `git push` na branch `main`.
2. No GitHub, abra **Settings → Pages → Deploy from a branch (`main` / `(root)`)**.

## Licenças

- **Stockfish 19 WASM (`nmrugg/stockfish.js` v19.0.1):** GPLv3 — [engine/LICENSE-STOCKFISH.txt](engine/LICENSE-STOCKFISH.txt).
- **chess.js (`v1.4.0`):** BSD 2-Clause — [vendor/LICENSE-CHESSJS.txt](vendor/LICENSE-CHESSJS.txt).
