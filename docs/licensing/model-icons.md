# Model icon review

Reviewed 2 January 2027 for the Anvil desktop app. The catalog has 14 local model families and four additional reference families. Names identify models in the interface. The adjacent [SVG symbols](../../src/components/ModelIcon.tsx) are Anvil navigation aids. They do not indicate verification, sponsorship or a relationship with a publisher.

**Decision.** Use independently drawn symbols for all 18 families. No vendor logo files or icon packs are included. We did not establish permission to ship the earlier logo-like drawings with recoloring, changed proportions and small-size variants. The table records the sources consulted and the resulting design choices. Service terms and individual model licenses have limited scopes. They are evidence about grants in those documents, not a legal determination about every use of a name or symbol.

| Family | Publisher evidence | Anvil symbol |
| --- | --- | --- |
| Qwen | [Qwen terms](https://qwen.ai/termsservice) identify protected brand assets. The [Qwen3 license, §6](https://huggingface.co/Qwen/Qwen3-8B/blob/main/LICENSE) provides no general trademark grant. | Faceted letter Q |
| Gemma | [Google Gemma terms, §4.2](https://ai.google.dev/gemma/terms) reserve trademark and logo rights. | Cut sapphire |
| DeepSeek | [DeepSeek service terms, §6](https://cdn.deepseek.com/policies/en-US/deepseek-terms-of-use.html) restrict brand use. We found no permission there for a redrawn whale logo. | Diving fluke and wave |
| Llama | [Llama 3.1 agreement, §5(a)](https://huggingface.co/meta-llama/Llama-3.1-8B-Instruct/blob/main/LICENSE) allows limited naming for attribution. The [Meta guidelines](https://www.meta.com/brand/resources/meta/company-brand/) cover the corporate symbol separately. | Llama wearing a scarf |
| Mistral | [Mistral brand guidelines](https://mistral.ai/brand/) exclude unofficial variants and recoloring. | Two mountains at sunset |
| GLM | [Z.ai's model card](https://huggingface.co/zai-org/GLM-5.2) gives no apparent permission for the Z.ai logo. [ZCode terms](https://zcode.z.ai/en/terms) concern a separate product. | Lightning bolt with speed lines |
| GPT-OSS | [OpenAI brand guidelines](https://openai.com/brand/) prohibit altering the marks. Open weights do not establish a logo grant. | Open package with floating lid |
| LFM | [Liquid AI license, §7](https://www.liquid.ai/lfm-license) limits trademark use to ordinary origin and notice purposes. | Two-tone water drop |
| Inkling | [Thinking Machines service terms](https://thinkingmachines.ai/legal/terms/) address consent for promotional uses. We found no general app-logo grant there. | Fountain pen nib |
| Nemotron | [NVIDIA logo policy](https://www.nvidia.com/en-us/about-nvidia/legal-info/logo-brand-usage/) requires express written authorization. | Processor with a round core |
| Phi | [Microsoft trademark guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks) distinguish descriptive mentions from licensed logo uses. | Greek phi in blue and teal |
| Kimi | [Kimi logo terms](https://www.kimi.com/zh-cn/policies/logo-usage-terms) restrict context and disallow recoloring and structural changes. The [brand book](https://www.kimi.com/en/resources/kimi-brand) provides a licensing contact. | Crescent and satellite |
| Muse | [Meta brand guidelines](https://www.meta.com/brand/resources/meta/company-brand/) do not establish permission for a modified Muse mark. | Paired notes |
| Nanbeige | The [model card](https://huggingface.co/Nanbeige/Nanbeige4.3-3B-FP8) lists Apache 2.0. [Section 6](https://www.apache.org/licenses/LICENSE-2.0) excludes a general trademark grant. | Gabled gateway |
| Claude | [Anthropic consumer terms](https://www.anthropic.com/legal/consumer-terms) restrict cross-product brand use. | Half sun above the horizon |
| GPT | [OpenAI brand guidelines](https://openai.com/brand/) disallow altered marks, including changes to shape and color. | Command prompt inside a speech bubble |
| Gemini | [Google brand guidance](https://about.google/brand-resource-center/guidance/) cautions against imitating product icons and distinctive color schemes. | Two offset blue lozenges |
| Grok | [Grok brand guidelines](https://spacexsi.com/legal/brand-guidelines) require supplied logo artwork to remain unchanged. | Ringed planet |

## Maintaining the set

Keep publisher names in plain text and retain a neutral stack for unrecognized filenames. A filename match does not authenticate a model. For a new family, add a row with the source reviewed and the chosen motif, then check both themes at 20, 28, 32 and 38 pixels. The [component tests](../../src/components/ModelIcon.test.tsx) check the catalog, artwork isolation and family selection. They cannot determine visual similarity or legal clearance.

If publisher artwork is proposed later, record the specific permission, source version, permitted transformations, attribution and distribution scope in the [asset review](README.md). A style change such as pixelation does not itself establish permission. See Chile's [copyright statute, art. 18(c)](https://www.bcn.cl/leychile/navegar?idNorma=28933&idParte=8636864) and [industrial property statute, art. 19 bis D](https://www.bcn.cl/leychile/navegar?idNorma=1179684&idParte=10356511).
