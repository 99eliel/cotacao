# CotaFácil — Sistema de Cotação v4.0

Sistema de cotação eletrônica conectado ao projeto Firebase `cotacao-78d9f`.


### Nova identidade visual v4.0

- Painel redesenhado como central de compras, com identidade visual própria.
- Nova tela inicial com o fluxo Solicitar → Comparar → Decidir.
- Sidebar e navegação com ícones vetoriais e estados mais claros.
- Cards de indicadores com hierarquia visual e leitura mais rápida.
- Cotações, tabelas, filtros, modais e comparativos redesenhados.
- Portal do fornecedor integrado à mesma identidade visual.
- Novo ícone do PWA e melhor adaptação para computador e celular.

## Novidades da v4.0

- CRUD completo de lojas: criar, editar, ativar/inativar e excluir.
- CRUD de produtos e fornecedores com preservação do histórico já gravado nas cotações.
- Cotações agora podem ser editadas, canceladas ou excluídas permanentemente.
- Exclusão de cotação remove também todos os convites/links ligados a ela.
- Cancelamento preserva dados e propostas, mas bloqueia novas respostas.
- Edição estrutural de uma cotação é protegida depois que algum fornecedor inicia uma resposta.
- Antes de respostas, é possível trocar loja, produtos e fornecedores da cotação.
- Depois de iniciada, continuam editáveis título, descrição e prazo.
- Gerenciamento de usuários dentro do próprio sistema.
- Criação de novos usuários do Firebase Authentication sem derrubar a sessão do administrador.
- Perfis `admin` e `gestor`.
- Permissões individuais do gestor para Cotações, Lojas, Produtos e Fornecedores.
- Ativar/inativar usuários.
- Desativar e reativar acesso ao sistema sem apagar o histórico.
- Enviar e-mail de redefinição de senha.
- Regras do Firestore atualizadas para validar as permissões no banco.
- PWA atualizado para cache `4.0.0`.

## Perfis e permissões

### Administrador

Possui acesso completo, incluindo a tela de Usuários.

Documento mínimo compatível para o administrador existente:

```text
usuarios/{UID}
nome: Nome do administrador
email: email@empresa.com
perfil: admin
ativo: true
```

O administrador não precisa receber manualmente o mapa `permissoes`; o perfil `admin` já libera todas as áreas pelas regras.

### Gestor

É criado pelo menu **Usuários** e pode receber permissões independentes:

```text
permissoes.cotacoes
permissoes.lojas
permissoes.produtos
permissoes.fornecedores
```

## Gerenciamento de contas

A tela Usuários permite:

- criar uma nova conta com e-mail e senha inicial;
- editar nome, perfil, permissões e status;
- ativar/inativar acesso;
- enviar redefinição de senha;
- desativar e reativar o acesso mantendo o perfil e o histórico.

A exclusão definitiva de outra conta no Firebase Authentication não é feita pelo navegador. Para apagar a conta Auth definitivamente, use o Console Firebase ou implemente futuramente um backend seguro com Firebase Admin SDK.

## Segurança das exclusões

- **Loja:** pode ser excluída; cotações antigas preservam a cópia dos dados da loja usada na época.
- **Produto:** pode ser excluído do catálogo; cotações antigas mantêm nome, unidade e especificação gravados.
- **Fornecedor:** pode ser excluído do cadastro; cotações antigas mantêm os dados registrados no convite/proposta.
- **Cotação:** a exclusão é permanente e apaga também seus convites.
- **Cancelar cotação:** recomendado quando é necessário encerrar o processo mantendo todo o histórico.

## Custo real e impostos

Quando o imposto for adicional:

```text
imposto por unidade = (preço base × percentual / 100) + imposto fixo por unidade
custo real unitário = preço base + imposto por unidade
total real = custo real unitário × quantidade
```

Quando o fornecedor marcar os impostos como já inclusos, o custo real inicial é igual ao preço informado. O gestor pode ajustar os impostos na análise.

> O cálculo é uma ferramenta comercial de comparação de custos e não substitui apuração fiscal/contábil específica.

## Firebase

Antes de usar a v4.0:

1. Ative Authentication por **E-mail/Senha**.
2. Mantenha seu administrador em `usuarios/{UID}` com `perfil: admin` e `ativo: true`.
3. Publique o novo `firestore-rules.txt`.
4. O Storage pode permanecer com as regras atuais, pois esta versão ainda não usa anexos.

Coleções:

- `usuarios`
- `lojas`
- `produtos`
- `fornecedores`
- `cotacoes`
- `convites`

## Deploy

```bash
firebase login
firebase use cotacao-78d9f
firebase deploy
```

O PWA usa cache versionado `4.0.0`, então a atualização é forçada sem necessidade de limpar o cache manualmente.
