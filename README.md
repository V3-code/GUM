<div align="center">

# GUM

### Sistema não oficial para jogar GURPS no Foundry Virtual Tabletop

Uma ferramenta não oficial para criar personagens, conduzir combates e administrar campanhas de GURPS no Foundry VTT.

![Versão](https://img.shields.io/badge/versão-1.7.0--beta-8a7d5f)
![Foundry VTT](https://img.shields.io/badge/Foundry_VTT-13–14-8a7d5f)
![Status](https://img.shields.io/badge/status-beta_funcional-4f6b58)
![Idiomas](https://img.shields.io/badge/idiomas-PT--BR_%7C_EN-596878)

</div>

## Instalação

No Foundry VTT, acesse **Game Systems → Install System**, cole a URL abaixo no campo **Manifest URL** e clique em **Install**:

```text
https://raw.githubusercontent.com/V3-code/GUM/master/system.json
```

As novas versões serão detectadas pelo próprio Foundry. Se preferir, você também pode [baixar o pacote v1.7.0-beta](https://github.com/V3-code/GUM/releases/download/v1.7.0-beta/gum.zip) ou consultar as [notas da versão](https://github.com/V3-code/GUM/releases/tag/v1.7.0-beta).

## O que o GUM oferece

- **Ficha completa:** atributos, perícias, vantagens, desvantagens, equipamentos, magias, poderes, recursos e cálculos derivados.
- **Árvores de melhorias** para personagens, equipamentos, vantagens, desvantagens, poderes e magias. Veja [como montar e administrar árvores](docs/talent-trees.pt-BR.md).
- **Ficha resumida opcional para Monstros/NPCs:** ações agrupadas, defesas ativas, RD visual recolhível, recursos e acesso rápido por favoritos. Veja o [guia da ficha resumida](docs/compact-actor-sheet.pt-BR.md).
- **Integração com o GCS:** importação de personagens, templates e bibliotecas, preservando nomes e siglas de tipos de dano em português ou inglês sem perder sua equivalência mecânica.
- **Fontes de conteúdo configuráveis:** cada mesa cria seus próprios compêndios e escolhe quais serão usados pelo sistema; os status do token são configurados diretamente nas opções do mundo.
- **Combate assistido:** aplicação de dano com RD sensível ao tipo, ferimentos, condições, efeitos, modificadores e gerenciamento de estados.
- **Modos de uso dos equipamentos** com editor por abas para corpo a corpo e distância, defesas ativas configuráveis, resumos de dano, busca de perícias na ficha e grupos de ataque para automações.
- **Inventário organizado:** filtros por região, busca de equipamentos e contêineres, fontes monetárias integradas e movimentação por arrastar e soltar.
- **Modificadores de equipamento:** o cálculo centralizado de preço e peso, suas etapas e a evolução planejada estão documentados em [`docs/equipment-modifiers.md`](docs/equipment-modifiers.md).
- **Ferramentas para o mestre:** Escudo do Mestre, solicitação de testes e navegadores de regras e conteúdos.

## Integrações opcionais

### GUM HUD

O módulo complementar [GUM HUD](https://github.com/V3-code/GUM-HUD) oferece uma interface compacta de combate ligada ao personagem, com manobras, opções de execução, ataques, defesas ativas, consumíveis, equipamentos rápidos, acesso resumido ao conteúdo da ficha e integração opcional com a hotbar do Foundry. O HUD respeita a propriedade dos atores, pode acompanhar o token controlado ou permanecer fixado em um personagem e também funciona sem token para atores mundiais.

Para instalá-lo pelo Foundry VTT, use o seguinte manifesto na área de módulos:

```text
https://raw.githubusercontent.com/V3-code/GUM-HUD/main/module.json
```

O GUM HUD é opcional e requer GUM 1.6.3-beta ou superior.

### GUM Animations

O módulo complementar [GUM Animations](https://github.com/V3-code/GUM-Animations) conecta os hooks públicos do sistema ao Automated Animations e permite configurar animações de uso e efeitos persistentes diretamente nos controles A-A dos Itens. Ele não altera as regras, rolagens ou efeitos mecânicos do GUM e não é necessário para utilizar o sistema.

Para instalá-lo pelo Foundry VTT, use o seguinte manifesto na área de módulos:

```text
https://github.com/V3-code/GUM-Animations/releases/latest/download/module.json
```

## Compatibilidade e desenvolvimento

| Informação | Estado atual |
| --- | --- |
| Versão do GUM | 1.7.0-beta |
| Foundry VTT mínimo | 13 |
| Foundry VTT verificado | 14 |
| Idiomas da interface | Português (Brasil) e inglês |
| Estado do projeto | Beta funcional, em melhoria de uso |

## Documentação e suporte

- [Motor temporal e exemplos importáveis (PT-BR)](docs/motor-temporal.pt-BR.md) · Em desenvolvimento, após a versão 1.7.0-beta.
- [Árvores de melhorias (PT-BR)](docs/talent-trees.pt-BR.md) · [Upgrade trees (English)](docs/talent-trees.md)
- [Histórico de alterações](CHANGELOG.md)
- [Manual de solicitação de testes](docs/test-request-manual.md)
- [Expressões de valor de Efeitos e Modificadores do Mestre](docs/effect-value-expressions.md)
- [Itens Condição, Itens Gatilho e gatilhos úteis — referência para IA](docs/referencias-ia/item-condicao-e-gatilho.md)
- [API pública para macros e módulos (PT-BR)](docs/API.pt-BR.md)
- [Public API for macros and modules (English)](docs/API.md)
- [Versões publicadas](https://github.com/V3-code/GUM/releases)
- [Relatar um problema ou sugerir uma melhoria](https://github.com/V3-code/GUM/issues)

## Conteúdo do pacote

O GUM distribui apenas a estrutura técnica de fichas, rolagens e automações, sem compêndios próprios do sistema. Ele **não inclui** catálogos, bibliotecas GCS, textos de regras, imagens, trechos de livros ou conteúdo pré-preenchido de GURPS. Cada grupo cria ou importa o conteúdo que utilizará em sua própria mesa, a partir dos materiais que possuir legitimamente.

### Comandos rápidos no chat

O namespace `/gum` oferece rolagens rápidas e exibe uma ajuda resumida no chat ao iniciar o sistema:

```text
/gum                         Exibe a ajuda
/gum nh 14-4                 Rola contra um NH informado
/gum furtividade-4           Usa o NH da perícia na ficha
/gum dmg 3d6+1 cont          Rola dano com botão para aplicar ao alvo
```

Aliases de NH: `n`, `niv`, `nivel` e `nível`. Aliases de dano: `d`, `damage` e `dano`.


## Autor e licença

Desenvolvido por [V3-Code](https://github.com/V3-code) e distribuído sob a licença [CC BY-NC-ND 4.0](LICENSE.md).

> **Projeto independente, gratuito e não oficial.** GURPS é marca registrada da Steve Jackson Games. O GUM não é afiliado, licenciado ou endossado pela Steve Jackson Games.

Solicitações relacionadas a direitos autorais ou marcas podem ser enviadas pela página de [issues](https://github.com/V3-code/GUM/issues).
