Saída
Exemplos corretos (esperado: ACEITA)
  ACEITA     ok  SILVA, J. A. LIMA, M.   (dois autores, o primeiro com duas iniciais)
  ACEITA     ok  ALVES FILHO, S. SOUZA NETO, M.   (sobrenomes com sufixo (FILHO, NETO))
  ACEITA     ok  SOUZA, J. da. S. e.   (infixos "da." e "e." entre as iniciais)
  ACEITA     ok  ALVES FILHO S. et al.   (um autor seguido de "et al.")
 
Exemplos incorretos (esperado: REJEITADA)
  REJEITADA  ok  silva, J. A.   (sobrenome em minúsculas)
  REJEITADA  ok  S, J.   (sobrenome com apenas uma letra)
  REJEITADA  ok  SOUZA, J da. S.   (inicial "J" sem ponto)
  REJEITADA  ok  SILVA, J. LIMA, M. et al.   ("et al." com mais de um autor)
 
Todos os 8 resultados conferem com o esperado.
