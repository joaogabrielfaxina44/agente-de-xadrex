# ♟️ Agente de Xadrez (100% Local • 0 Tokens • GitHub Pages)

Assistente tático de xadrez que roda **100% no navegador** (sem backend, sem APIs pagas e sem gastar tokens), usando **Stockfish 19 compilado para WebAssembly** (`stockfish-19-lite-single`).

## Recursos

- **Motor local sem custo:** Stockfish 19 (WASM single-thread com NNUE) rodando em *Web Worker*, compatível diretamente com **GitHub Pages** sem precisar de cabeçalhos `COOP/COEP`.
- **Prioridade para vitória mais rápida:** Avalia e exibe o melhor lance com setas visuais, pontuação (`+1.50` / `Mate em N`) e Top 3 variantes (`MultiPV`).
- **Abinha Flutuante (Always-on-Top):** Usa a **Document Picture-in-Picture API** para abrir uma mini-janela flutuante com o melhor lance e mini-tabuleiro com seta por cima de outras abas/janelas.
- **Captura de Tela / Aba (`getDisplayMedia`):** Permite capturar a janela ou aba de uma partida contra bot, calibrar os 2 cantos do tabuleiro e detectar lances automaticamente por visão computacional local (`Canvas 2D`) + validação legal com `chess.js`.
- **Bot de Treino Integrado:** Opção para testar o agente diretamente na própria página contra um bot local com força ajustável (`Skill Level 0–20`).

## Como ativar no GitHub Pages

1. Faça `git push` dos arquivos para a branch `main`.
2. No GitHub, abra **Settings → Pages**.
3. Em **Source**, selecione **Deploy from a branch**.
4. Escolha a branch **`main`** e a pasta **`/ (root)`**, depois clique em **Save**.
5. Acesse `https://joaogabrielfaxina44.github.io/agente-de-xadrex/`.

## Como usar contra um Bot

1. Abra o site no Chrome ou Edge.
2. Clique em **🪟 Abrir Abinha Flutuante** para deixar a janela de sugestão sempre visível por cima.
3. Para acompanhar outro tabuleiro na tela: vá na aba **📺 Capturar Tela / Aba do Bot**, clique em **▶ Selecionar Janela / Aba**, escolha a aba do jogo e clique nos **2 cantos do tabuleiro** para calibrar.
4. Ou, se quiser testar na hora, marque **🤖 Jogar aqui contra Bot local** nas configurações à direita.

## Licenças e Créditos

- **Stockfish 19 WASM (`nmrugg/stockfish.js` v19.0.1):** GPLv3 — veja [engine/LICENSE-STOCKFISH.txt](engine/LICENSE-STOCKFISH.txt).
- **chess.js (`v1.4.0`):** BSD 2-Clause — veja [vendor/LICENSE-CHESSJS.txt](vendor/LICENSE-CHESSJS.txt).
