# Calma Launcher

Launcher Android minimalista com favoritos, grupos e limites de uso. A interface usa React Native/Expo; um módulo Kotlin usa `UsageStatsManager` e, no modo Device Owner, `DevicePolicyManager` para suspender apps bloqueados.

## MVP

- Favoritos e grupos de apps.
- Limites diários individuais, por app dentro de um grupo e somados por grupo.
- Um horário proibido por app ou grupo.
- Configuração e estatísticas armazenadas localmente.
- Monitoramento nativo em primeiro plano com notificação persistente.

## Setup

Veja [SETUP.md](SETUP.md) para gerar a build, conceder acesso ao uso e provisionar o aparelho como Device Owner via ADB. Este projeto requer uma build Android própria; Expo Go não contém o módulo nativo.

## Estado

Protótipo em desenvolvimento. A suspensão de novas aberturas é nativa, mas a leitura de estatísticas pode atrasar e não há garantia de fechar instantaneamente um app que já estava aberto ao atingir o limite. O comportamento ainda precisa ser validado no aparelho-alvo.
