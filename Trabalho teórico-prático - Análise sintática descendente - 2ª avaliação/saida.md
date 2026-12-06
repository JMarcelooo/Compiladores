Entrada: a[a[c:c]]
  S  → a [ A ] S'
    A  → S
      S  → a [ A ] S'
        A  → B
          B  → C B'
            C  → c
            B' → : C
              C  → c
        S' → λ
    S' → λ
ACEITA

Entrada: a[a[cc:c]]
  S  → a [ A ] S'
    A  → S
      S  → a [ A ] S'
        A  → B
          B  → C B'
            C  → c
ERRO no 6º caractere ('c'): M[B', c] vazia
