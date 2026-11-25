# Ligma Launcher — setup de desenvolvimento

O projeto combina a interface React Native/Expo com um módulo Kotlin local. O módulo é necessário para listar apps Android, consultar `UsageStatsManager` e aplicar `DevicePolicyManager.setPackagesSuspended()` quando o app é Device Owner.

## Build

Expo Go não inclui esse módulo nativo. Gere um development build ou APK com EAS:

```sh
npx eas-cli@latest login
npx eas-cli@latest init
npx eas-cli@latest update:configure
npx eas-cli@latest build --platform android --profile preview
```

`eas init` e `update:configure` vinculam este projeto a uma conta Expo e gravam o project ID localmente. O perfil `preview` gera uma build instalável para uso próprio. O ambiente atual não tem Java nem Android SDK; por isso, use EAS Build ou configure esses componentes localmente.

## Provisionar como Device Owner

Device Owner dá ao app poder administrativo sobre o aparelho. Para o modo de desenvolvimento por ADB:

1. Instale a build no aparelho e conecte-o ao ADB com depuração USB ativa.
2. O Android exige um aparelho elegível para provisionamento; remova as contas existentes antes de tentar. Alguns fabricantes exigem uma restauração de fábrica.
3. Execute:

   ```sh
   adb shell dpm set-device-owner com.ligmalauncher.ligma_launcher/expo.modules.devicepolicy.BlockAdminReceiver
   ```

4. Abra o Ligma Launcher. Sem Device Owner, aceite o pedido do Android para usá-lo como app de início; se o pedido for fechado, toque em **Definir como launcher padrão**. Com Device Owner, o app registra a preferência de início ao abrir.
5. Pressione o botão Home para confirmar que o Android volta ao Ligma Launcher. O Android inicia o app HOME escolhido após reiniciar o aparelho.
6. Abra as configurações do Ligma Launcher e conceda **Acesso ao uso** nas configurações especiais do Android. A notificação persistente indica que o serviço nativo de monitoramento está ativo.

Não faça o provisionamento no seu aparelho principal sem backup. O Android impede que o usuário simplesmente desinstale um Device Owner ativo. O Ligma Launcher mostra um botão de desativação enquanto estiver como Device Owner; ele tenta liberar os apps suspensos e limpar a propriedade antes de sair. Essa limpeza usa uma API Android depreciada para desenvolvimento e o Android descreve a remoção como best-effort.

## Limites conhecidos deste MVP

- O serviço reavalia regras a cada 15 segundos. O bloqueio de novas aberturas ocorre assim que o Android disponibiliza os dados de uso ao `UsageStatsManager`; o instante pode atrasar em relação ao limite configurado. Este corte não promete fechar instantaneamente a tela de um app que já estava aberto quando o limite foi atingido.
- O uso é contado no dia local do aparelho. Mudanças manuais de relógio/fuso podem afetar o cálculo.
- Neste primeiro corte, cada app pode ter um limite individual global e limites individuais dentro de grupos; cada grupo também pode ter um limite combinado. Há um único intervalo proibido por app/grupo.
- Android e fabricante podem encerrar um serviço em primeiro plano. O serviço usa `START_STICKY`, mas ainda é necessário validar comportamento no aparelho-alvo.
- `QUERY_ALL_PACKAGES` é necessário para mostrar o catálogo completo de apps. Esta configuração destina-se a sideload/uso próprio; publicação na Play Store exigiria revisar as regras de visibilidade de pacotes e o modelo de Device Owner.
- O launcher ativo não pode ser suspenso pelo próprio Device Owner; os apps configurados como alvo podem.

## OTA

Depois de `update:configure` e de uma build com `runtimeVersion` compatível, publique mudanças JavaScript/estilos com `npx eas-cli@latest update --channel preview --message "..."`. Mudanças em Kotlin, permissões, manifest, plugins ou dependências nativas precisam de uma nova build Android antes que OTA possa usá-las. Este projeto usa a política `appVersion`: incremente `expo.version` em `app.json` sempre que alterar o código ou as dependências nativas; isso cria um runtime novo e evita enviar JS incompatível a um binário antigo.
