# ♟️ Agente de Xadrez (Leitura de Tela a cada 1s • 100% Local • 0 Tokens)

Assistente tático de xadrez que roda **100% no navegador** (pronto para **GitHub Pages**, sem backend e sem gastar tokens).

## Como funciona

1. **Captura de qualquer aba ou janela (`getDisplayMedia`):** Selecione a aba onde está o tabuleiro (Chess.com, Lichess ou qualquer outro site) e marque os **2 cantos** do tabuleiro.
2. **Foto a cada 1 segundo + IA Visual local (`TensorFlow.js`):** Um modelo neural local (`models/chessbot/`) classifica todas as 64 casas da foto automaticamente — acompanhando lances em tempo real e funcionando mesmo se você começar no meio da partida ou se o adversário responder rápido.
3. **Stockfish 19 WASM (0 tokens):** Sempre que for a sua vez, calcula a melhor jogada com **4 níveis reais** (*Leve*, *Moderado*, *Forte* e *Mate Rápido*) e **MultiPV** (1ª, 2ª e 3ª melhores jogadas).
4. **Janelinha Flutuante (*Document Picture-in-Picture*):** Fica sempre visível por cima do Chrome mostrando a jogada recomendada, alternativas e o mini-tabuleiro com setas.

## Como ativar no GitHub Pages

1. Faça `git push` para a branch `main`.
2. No GitHub, abra **Settings → Pages → Deploy from a branch (`main` / `(root)`)**.

## Licenças e Créditos

- **Stockfish 19 WASM (`nmrugg/stockfish.js` v19.0.1):** GPLv3 — [engine/LICENSE-STOCKFISH.txt](engine/LICENSE-STOCKFISH.txt).
- **chess.js (`v1.4.0`):** BSD 2-Clause — [vendor/LICENSE-CHESSJS.txt](vendor/LICENSE-CHESSJS.txt).
- **ChessboardFenTensorflowJs (`Elucidation`):** MIT — [models/chessbot/LICENSE-CHESSBOT.txt](models/chessbot/LICENSE-CHESSBOT.txt).
