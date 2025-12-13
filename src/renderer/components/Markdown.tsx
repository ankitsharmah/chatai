import { sanitizeUrl } from '@braintree/sanitize-url'
import { useTheme } from '@mui/material'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown from 'react-markdown'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { a11yDark, atomDark } from 'react-syntax-highlighter/dist/esm/styles/prism'
import rehypeKatex from 'rehype-katex'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import * as codeblockStateRecorder from '../packages/codeblock_state_recorder'
import * as latex from '../packages/latex'
import * as toastActions from '../stores/toastActions'
import { isRenderableCodeLanguage } from './Artifact'

import 'katex/dist/katex.min.css' // `rehype-katex` does not import the CSS for you
import NiceModal from '@ebay/nice-modal-react'
import ArrowForwardIosIcon from '@mui/icons-material/ArrowForwardIos'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import ExpandLessIcon from '@mui/icons-material/ExpandLess'
import PlayCircleIcon from '@mui/icons-material/PlayCircle'
import { copyToClipboard } from '@/packages/navigator'
import { MessageMermaid, SVGPreview } from './Mermaid'

export default function Markdown(props: {
  children: string
  enableLaTeXRendering?: boolean
  enableMermaidRendering?: boolean
  hiddenCodeCopyButton?: boolean
  className?: string
  generating?: boolean
  preferCollapsedCodeBlock?: boolean
}) {
  const {
    children,
    enableLaTeXRendering = true,
    enableMermaidRendering = true,
    hiddenCodeCopyButton,
    preferCollapsedCodeBlock,
    className,
    generating,
  } = props
  return useMemo(
    () => (
      <ReactMarkdown
        remarkPlugins={enableLaTeXRendering ? [remarkGfm, remarkMath, remarkBreaks] : [remarkGfm, remarkBreaks]}
        rehypePlugins={[rehypeKatex]}
        className={`break-words ${className || ''}`}
        // react-markdown 默认的 defaultUrlTransform 会错误地编码 URL 中的 Query，比如 & 会被编码成 &amp;
        // 这里改用 sanitizeUrl 库，同时也可以避免 XSS 攻击
        urlTransform={(url) => sanitizeUrl(url)}
        components={{
          code: (props: any) =>
            CodeRenderer({
              ...props,
              hiddenCodeCopyButton,
              enableMermaidRendering,
              generating,
              preferCollapsedCodeBlock,
            }),
          a: ({ node, ...props }) => (
            <a
              {...props}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                e.stopPropagation()
              }}
            />
          ),
        }}
      >
        {enableLaTeXRendering ? latex.processLaTeX(children) : children}
      </ReactMarkdown>
    ),
    [children, enableLaTeXRendering, enableMermaidRendering, generating]
  )
}

export function CodeRenderer(props: {
  children: string
  className?: string
  hiddenCodeCopyButton?: boolean
  generating?: boolean
  enableMermaidRendering?: boolean
  preferCollapsedCodeBlock?: boolean
}) {
  const theme = useTheme()
  return useMemo(() => {
    const { children, className, hiddenCodeCopyButton, generating, enableMermaidRendering, preferCollapsedCodeBlock } =
      props
    const language = /language-(\w+)/.exec(className || '')?.[1] || 'text'
    if (!String(children).includes('\n')) {
      return <InlineCode children={children} className={className} />
    }
    if (language === 'mermaid' && enableMermaidRendering) {
      return <MessageMermaid source={String(children)} theme={theme.palette.mode} generating={generating} />
    }
    if (
      language === 'svg' ||
      (language === 'text' && String(children).startsWith('<svg')) ||
      (language === 'xml' && String(children).startsWith('<svg')) ||
      (language === 'html' && String(children).startsWith('<svg'))
    ) {
      return (
        <div>
          <BlockCode
            children={children}
            hiddenCodeCopyButton={hiddenCodeCopyButton}
            language={language}
            preferCollapsed={true}
            generating={generating}
          />
          <SVGPreview xmlCode={String(children)} className="max-w-sm" generating={generating} />
        </div>
      )
    }
    return (
      <BlockCode
        children={children}
        hiddenCodeCopyButton={hiddenCodeCopyButton}
        language={language}
        preferCollapsed={preferCollapsedCodeBlock}
        generating={generating}
      />
    )
  }, [props.children, theme.palette.mode, props.enableMermaidRendering, props.generating])
}

function InlineCode(props: { children: string; className?: string }) {
  const { children, className } = props
  const theme = useTheme()
  return (
    <code
      className={className}
      style={{
        backgroundColor: theme.palette.mode === 'dark' ? '#333' : '#f1f1f1',
        padding: '2px 4px',
        margin: '0 4px',
        borderRadius: '4px',
        border: '1px solid',
        borderColor: theme.palette.mode === 'dark' ? '#444' : '#ddd',
      }}
    >
      {children}
    </code>
  )
}

function BlockCode(props: {
  language: string
  children: string
  hiddenCodeCopyButton?: boolean
  preferCollapsed?: boolean
  generating?: boolean
}) {
  const { children, hiddenCodeCopyButton, preferCollapsed, language, generating } = props
  const theme = useTheme()
  const { t } = useTranslation()

  const initialState = useMemo(
    () =>
      codeblockStateRecorder.needCollapse({
        content: String(children),
        language,
        generating,
        preferCollapsed,
      }),
    []
  )
  const [collapsedState, setCollapsedState] = useState<codeblockStateRecorder.CodeblockState>(initialState)
  useEffect(() => {
    if (generating) {
      codeblockStateRecorder.saveState({
        content: String(children),
        language,
        generating,
        preferCollapsed,
        collapsed: false, // 如果重新生成消息，那么这个代码快应该保持展开的状态
      })
    }
  }, [generating])

  const languageName = useMemo(() => {
    return language.toUpperCase()
  }, [language])
  const isRenderableCode = useMemo(() => isRenderableCodeLanguage(language), [language])

  const onClickCollapse = (event: React.MouseEvent) => {
    event.stopPropagation() // 优化搜索窗口中的展开逻辑
    event.preventDefault()
    const newState = codeblockStateRecorder.saveState({
      collapsed: !collapsedState.collapsed,
      content: String(children),
      language,
      generating,
      preferCollapsed,
    })
    setCollapsedState(newState)
  }
  const onClickCopy = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation() // 优化搜索窗口中的展开逻辑
      event.preventDefault()
      copyToClipboard(String(children))
      toastActions.add(t('copied to clipboard'))
    },
    [children]
  )
  const onClickArtifact = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation() // 优化搜索窗口中的展开逻辑
      event.preventDefault()
      NiceModal.show('artifact-preview', {
        htmlCode: String(children),
      })
    },
    [children]
  )

  return (
    <div>
      <div
        className="py-0.5 px-1"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          width: '100%',
          backgroundColor: 'rgb(50, 50, 50)',
          fontFamily:
            'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
          borderTopLeftRadius: '0.3rem',
          borderTopRightRadius: '0.3rem',
          borderBottomLeftRadius: '0',
          borderBottomRightRadius: '0',
        }}
      >
        <div className="flex items-center">
          <span
            className="text-gray-400/30 mx-1"
            style={{
              fontSize: theme.typography.body1.fontSize,
            }}
          >
            {languageName}
          </span>
        </div>
        <div className="flex items-center">
          {collapsedState.shouldCollapse &&
            (collapsedState.collapsed ? (
              <ArrowForwardIosIcon
                className="cursor-pointer text-white opacity-30 hover:bg-gray-800 hover:opacity-100 mx-1"
                fontSize="small"
                onClick={onClickCollapse}
              />
            ) : (
              <ArrowForwardIosIcon
                className="cursor-pointer text-white opacity-30 hover:bg-gray-800 hover:opacity-100 mx-1 rotate-90"
                fontSize="small"
                onClick={onClickCollapse}
              />
            ))}
          {isRenderableCode && (
            <PlayCircleIcon
              className="cursor-pointer text-white opacity-30 hover:bg-gray-800 hover:opacity-100 mx-1"
              fontSize="small"
              onClick={onClickArtifact}
            />
          )}
          {!hiddenCodeCopyButton && (
            <ContentCopyIcon
              className="cursor-pointer text-white opacity-30 hover:bg-gray-800 hover:opacity-100 mx-1"
              fontSize="small"
              onClick={onClickCopy}
            />
          )}
        </div>
      </div>
      <div style={{ position: 'relative' }} className="group">
        <div className={collapsedState.collapsed ? 'max-h-28 overflow-hidden' : ''}>
          <SyntaxHighlighter
            children={children}
            style={theme.palette.mode === 'dark' ? atomDark : a11yDark}
            language={language}
            PreTag="div"
            customStyle={{
              marginTop: '0',
              margin: '0',
              borderTopLeftRadius: '0',
              borderTopRightRadius: '0',
              borderBottomLeftRadius: '0.3rem',
              borderBottomRightRadius: '0.3rem',
              border: 'none',
            }}
          />
        </div>
        {collapsedState.collapsed && (
          <div
            style={{
              position: 'absolute',
              bottom: 0,
              left: 0,
              right: 0,
              height: '80px',
              background: 'linear-gradient(transparent, rgba(0,0,0,0.8))',
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'flex-end',
              cursor: 'pointer',
            }}
            onClick={onClickCollapse}
          >
            <span className="text-white mb-2 font-bold">{t('Show all ({{x}})', { x: collapsedState.lines })}</span>
          </div>
        )}
        {!collapsedState.collapsed && collapsedState.shouldCollapse && (
          <span
            className="
                                absolute bottom-0 left-0 right-0 w-12 mx-auto
                                cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity duration-300
                                text-white font-bold bg-slate-600/80 py-0 px-4 rounded-t-md"
            onClick={onClickCollapse}
          >
            <ExpandLessIcon className="text-white" fontSize="small" />
          </span>
        )}
      </div>
    </div>
  )
}


// import { Client } from "undici";
// import { calculateInfluxFurnaceMetrics } from '../utils/influxFurnaceCalculations.js';
// import { queryData } from '../config/influxDB.js';

// // Initialize Ollama client
// const ollama = new Client("https://llm.swayatt.com/", {
//   keepAliveTimeout: 60000,
//   keepAliveMaxTimeout: 120000,
//   headersTimeout: 0,
//   bodyTimeout: 0,
//   pipelining: 1
// });

// class OptimizationAnalyzer {
//   constructor(model = "gpt-oss:latest") {
//     this.model = model;
//   }

//   async chatWithRetry(messages, maxRetries = 4) {
//     for (let attempt = 1; attempt <= maxRetries; attempt++) {
//       try {
//         console.log(`🔄 API call attempt ${attempt}/${maxRetries}`);
        
//         const response = await ollama.request({
//           method: "POST",
//           path: "/v1/chat/completions",
//           headers: {
//             "Content-Type": "application/json",
//             "Accept": "application/json",
//             "Cache-Control": "no-transform",
//             "Connection": "keep-alive"
//           },
//           body: JSON.stringify({
//             model: this.model,
//             stream: false,
//             messages
//           })
//         });
// console.log("tis ",JSON.stringify(response))
//         // Parse the response
//         const chunks = [];
//         for await (const chunk of response.body) {
//           chunks.push(chunk);
//         }
//         console.log(chunks)
//         const responseText = Buffer.concat(chunks).toString('utf-8');
//         const parsedResponse = JSON.parse(responseText);
        
//         if (parsedResponse.choices && parsedResponse.choices[0]?.message?.content) {
//           console.log(`✅ API call successful on attempt ${attempt}`);
//           return parsedResponse.choices[0].message.content;
//         }
        
//         throw new Error('Invalid response format from API');
        
//       } catch (error) {
//         console.error(`❌ Attempt ${attempt} failed:`, error.message);
        
//         if (attempt === maxRetries) {
//           throw error;
//         }
        
//         // Exponential backoff
//         const waitTime = attempt * 2000;
//         console.log(`⏳ Waiting ${waitTime}ms before retry...`);
//         await new Promise(resolve => setTimeout(resolve, waitTime));
//       }
//     }
    
//     throw new Error('Max retries exceeded');
//   }

//   async analyzeMetrics(dateWiseMetrics, machineConfig) {
//     const maxRetries = 4;
//     const parsingPatterns = [
//       // Pattern 1: Standard JSON parsing with preprocessing
//       (text) => {
//         // Remove DeepSeek-R1 reasoning tags
//         let cleanText = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
//         cleanText = cleanText.replace(/```json\n?|```\n?/g, '').trim();
//         return JSON.parse(cleanText);
//       },
//       // Pattern 2: Extract JSON from mixed content
//       (text) => {
//         // Remove reasoning tags first
//         let cleanText = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
//         const jsonMatch = cleanText.match(/\{[\s\S]*\}/);
//         if (jsonMatch) {
//           return JSON.parse(jsonMatch[0]);
//         }
//         throw new Error('No JSON found');
//       },
//       // Pattern 3: Fix common JSON issues
//       (text) => {
//         let cleanText = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
//         cleanText = cleanText.replace(/```json\n?|```\n?/g, '').trim();
//         cleanText = cleanText.replace(/,\s*}/g, '}').replace(/,\s*]/g, ']');
//         return JSON.parse(cleanText);
//       },
//       // Pattern 4: Extract between first { and last }
//       (text) => {
//         let cleanText = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
//         const firstBrace = cleanText.indexOf('{');
//         const lastBrace = cleanText.lastIndexOf('}');
//         if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
//           const jsonStr = cleanText.substring(firstBrace, lastBrace + 1);
//           return JSON.parse(jsonStr);
//         }
//         throw new Error('No valid JSON structure found');
//       }
//     ];

//     for (let attempt = 1; attempt <= maxRetries; attempt++) {
//       try {
//         console.log(`🔄 Optimization analysis attempt ${attempt}/${maxRetries}`);
        
//         const prompt = this.buildAnalysisPrompt(dateWiseMetrics, machineConfig);
//         // console.log(prompt)
//         const messages = [
//           {
//             role: "system",
//             content: this.getSystemContext()
//           },
//           {
//             role: "user",
//             content: prompt
//           }
//         ];
        
//         const analysisText = await this.chatWithRetry(messages, 3);
        
//         // Log raw response for debugging (first 200 chars)
//         console.log(`📝 Raw response preview: ${analysisText}...`);
        
//         // Try multiple parsing patterns
//         let optimizationData;
//         let parseSuccess = false;
        
//         for (let i = 0; i < parsingPatterns.length; i++) {
//           try {
//             console.log(`🔍 Trying parsing pattern ${i + 1}`);
//             optimizationData = parsingPatterns[i](analysisText);
            
//             // Validate required structure
//             if (optimizationData.priorityStrategies && 
//                 Array.isArray(optimizationData.priorityStrategies) &&
//                 optimizationData.priorityStrategies.length > 0) {
//               parseSuccess = true;
//               console.log(`✅ Successfully parsed with pattern ${i + 1}`);
//               break;
//             }
//           } catch (patternError) {
//             console.log(`❌ Pattern ${i + 1} failed:`, patternError.message);
//             continue;
//           }
//         }

//         if (parseSuccess) {
//           return optimizationData;
//         }
        
//         console.log(`⚠️ All parsing patterns failed on attempt ${attempt}`);
        
//         // If this is the last attempt, use fallback
//         if (attempt === maxRetries) {
//           console.log('🔄 Max retries reached, using fallback optimization');
//           return this.generateFallbackOptimization(dateWiseMetrics, machineConfig);
//         }
        
//         // Wait before retry (exponential backoff)
//         await new Promise(resolve => setTimeout(resolve, attempt * 1000));
        
//       } catch (error) {
//         console.error(`❌ Attempt ${attempt} failed:`, error.message);
        
//         if (attempt === maxRetries) {
//           console.log('🔄 Max retries reached, using fallback optimization');
//           return this.generateFallbackOptimization(dateWiseMetrics, machineConfig);
//         }
        
//         // Wait before retry
//         await new Promise(resolve => setTimeout(resolve, attempt * 1000));
//       }
//     }

//     // Fallback if all retries failed
//     return this.generateFallbackOptimization(dateWiseMetrics, machineConfig);
//   }

//   buildAnalysisPrompt(metrics, config) {
//     const dates = Object.keys(metrics);
    
//     // Calculate comprehensive metrics across all days
//     const allMetrics = dates.map(date => metrics[date]);
//     const avgTemp = allMetrics.reduce((sum, m) => sum + (m?.temperature?.avgTemp || 660), 0) / allMetrics.length;
//     const maxDeviation = Math.max(...allMetrics.map(m => m?.temperature?.avgDeviation || 0));
//     const avgPhaseImbalance = allMetrics.reduce((sum, m) => sum + (m?.phase?.imbalancePercent || 0), 0) / allMetrics.length;
//     const totalEnergySpikes = allMetrics.reduce((sum, m) => sum + (m?.energy?.spikeCount || 0), 0);
//     const avgOscillation = allMetrics.reduce((sum, m) => sum + (m?.temperature?.oscillationAmplitude || 0), 0) / allMetrics.length;
//     const avgEfficiency = allMetrics.reduce((sum, m) => sum + (m?.efficiency?.overall || 75), 0) / allMetrics.length;
    
//     // Get latest day detailed metrics
//     const latestDay = metrics[dates[dates.length - 1]] || {};
//     const ph1Current = latestDay?.phase?.avgPH1 || 45;
//     const ph2Current = latestDay?.phase?.avgPH2 || 42;
//     const ph3Current = latestDay?.phase?.avgPH3 || 44;
//     const maxTemp = latestDay?.temperature?.max || 670;
//     const minTemp = latestDay?.temperature?.min || 650;
//     const totalEnergy = latestDay?.energy?.total || 2400;
//     const avgEnergy = latestDay?.energy?.average || 100;
//     const heaterOnTime = latestDay?.heater?.onTimeHours || 18;
//     const heaterOffTime = latestDay?.heater?.offTimeHours || 6;
//     const peakPower = latestDay?.energy?.peak || 150;
//     const idleTime = latestDay?.heater?.idleTimeHours || 2;
    
//     return `COMPREHENSIVE FURNACE OPTIMIZATION ANALYSIS

// FURNACE PERFORMANCE DATASET (${dates.length} days analysis):
// ${JSON.stringify(metrics, null, 2)}

// CRITICAL PERFORMANCE METRICS:

// COST & ENVIRONMENTAL PARAMETERS:
// - Electricity Rate: ₹10 per kWh (Industrial tariff)
// - CO2 Emission Factor: 0.62 kg CO2 per kWh

// STRATEGY GENERATION REQUIREMENTS:

// Dynamic Strategy Count: Generate 2-6 optimization strategies based on:
// - Temperature deviation severity (>3°C = strategy needed)
// - Phase imbalance level (>5% = strategy needed)
// - Energy spike frequency (>4/day = strategy needed)
// - Duty cycle inefficiency (outside 70-80% = strategy needed)
// - Overall efficiency rating (<80% = strategy needed)

// Calculation Standards (NO DUPLICATES):
// - powerReduction: Realistic % reduction in total daily energy consumption
// - efficiency: Overall furnace performance improvement percentage
// - powerSaved: Actual kWh reduction per day from current baseline
// - costSaved: Daily savings using ₹10/kWh 
// - co2Reduced: Daily CO2 reduction using 0.62 kg/kWh factor
// - Yearly projections: Daily values × 365 days

// RETURN COMPREHENSIVE JSON RESPONSE:
// {
//   "priorityStrategies": [
//     {
//       "name": "Descriptive Strategy Name",
//       "performanceTag": "eg: Best Performer , High Impact , Efficiency Booster , saving",
//       "efficiencyGain": "+X.X%",
//       "description": "Strategy description",
//       "metrics": {
//         "powerSaved": "XXX kWh/day",
//         "costSaved": "₹XXXX/day",
//         "co2Reduced": "XX.X kg/day"
//       },
//       "strategyMetrics": {
//         "powerReduction": "XX.X%",
//         "co2ReductionYearly": "XXXXX kg/year",
//         "costSavingsYearly": "₹XXXXXX/year",
//         "implementationWeeks": "X-X weeks",
//         "efficiency": "+XX.X%"
//       },
//       "strategyDetails": "• Action 1\n• Action 2\n• Action 3\n• Action 4",
//       "strategyImpact": "Impact statement",
//       "implementationTimeline": {
//         "Week 1-2": "Planning phase",
//         "Week 3-4": "Testing phase",
//         "Week 5-6": "Implementation",
//         "Week 7+": "Full deployment"
//       },
//       "phaseDetails": {
//         "phase1": {
//           "weekLabel": "Week 1-2",
//           "mainOutcome": "Outcome",
//           "operationalImpact": "Impact",
//           "checklist": [
//             {"task": "Task name", "description": "Task description", "completed": false}
//           ]
//         },
//         "phase2": {
//           "weekLabel": "Week 3-4",
//           "mainOutcome": "Outcome",
//           "operationalImpact": "Impact",
//           "checklist": [
//             {"task": "Task name", "description": "Task description", "completed": false}
//           ]
//         },
//         "phase3": {
//           "weekLabel": "Week 5-6",
//           "mainOutcome": "Outcome",
//           "operationalImpact": "Impact",
//           "checklist": [
//             {"task": "Task name", "description": "Task description", "completed": false}
//           ]
//         },
//         "phase4": {
//           "weekLabel": "Week 7+",
//           "mainOutcome": "Full optimization",
//           "operationalImpact": "Maximum efficiency",
//           "checklist": [
//             {"task": "Monitoring", "description": "Continuous optimization", "completed": false}
//           ]
//         }
//       }
//     }
//   ],
//   "estimatedROI": {
//     "monthlyKwhSaved": 0,
//     "monthlyCostSaved": 0,
//     "co2ReductionKg": 0,
//     "paybackPeriod": "X-X months"
//   }
// }

// CRITICAL INSTRUCTIONS:
// - Generate 2-6 strategies based on data analysis in the specified JSON format (not fixed count)
// - Each strategy must address different optimization areas (NO DUPLICATES)
// - Use ₹10/kWh for all cost calculations 
// - Use 0.62 kg CO2/kWh for all emission calculations
// - Ensure realistic and achievable metrics based on actual furnace data
// - Format strategyDetails as bullet points with \n separators
// - dont leave any field empty or as "TBD" give all fields proper values
// - Ensure all fields are properly formatted and validated
// - All values for power savings, cost savings, and CO2 reductions must be calculated and presented as Yearly projections (365 days)
// - Focus on measurable, quantifiable improvements
// - Return ONLY valid JSON format without any additional text, tables or other formats
// - Use only metrics and values provided in the input data for calculations ` }

//   getSystemContext() {
//     return `You are an expert industrial furnace optimization consultant with deep expertise in thermal systems, electrical engineering, and energy efficiency. Your role is to analyze comprehensive furnace operational data and generate actionable optimization strategies.

// EXPERTISE AREAS:
// - Thermal process optimization and temperature control systems
// - Electrical load balancing and phase current optimization
// - Energy consumption analysis and efficiency improvement
// - Industrial heating system automation and control
// - Predictive maintenance and operational optimization
// - Cost-benefit analysis and ROI calculations
// - Environmental impact assessment and CO2 reduction strategies

// ANALYSIS APPROACH:
// 1. Thoroughly analyze all provided furnace data across multiple days
// 2. Identify optimization opportunities based on performance benchmarks
// 3. Generate 2-6 unique strategies (dynamic count based on data insights)
// 4. Prioritize strategies by impact potential and implementation feasibility
// 5. Calculate accurate financial and environmental metrics
// 6. Provide detailed implementation roadmaps with realistic timelines

// RESPONSE REQUIREMENTS:
// - Return ONLY valid JSON format without any markdown, explanations, or reasoning
// - Do not include <think> tags, code blocks, or any text outside JSON
// - Generate strategies only for areas showing optimization potential
// - Ensure each strategy addresses different aspects (no duplicates)
// - Use precise calculations with ₹10/kWh electricity rate and 0.62 kg CO2/kWh emission factor
// - Provide realistic and achievable improvement percentages
// - Include comprehensive implementation phases with specific tasks



// Generate comprehensive, data-driven optimization strategies that deliver measurable results.`;
//   }


  


  

//   parseGeminiResponse(text, dateWiseMetrics) {
//     try {
//       // Attempt 1: Direct JSON parse
//       let analysisData = typeof text === 'string' ? JSON.parse(text) : text;
//       return analysisData;
//     } catch (parseError1) {
//       try {
//         // Attempt 2: Extract JSON from markdown code blocks
//         const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
//         if (jsonMatch && jsonMatch[1]) {
//           return JSON.parse(jsonMatch[1].trim());
//         } else {
//           throw new Error('No JSON block found');
//         }
//       } catch (parseError2) {
//         try {
//           // Attempt 3: Clean and fix malformed JSON
//           let fixedText = text;
          
//           // Remove HTML entities
//           fixedText = fixedText.replace(/&quot;/g, '"')
//                               .replace(/&amp;/g, '&')
//                               .replace(/&lt;/g, '<')
//                               .replace(/&gt;/g, '>')
//                               .replace(/&#39;/g, "'");
          
//           // Fix common JSON issues
//           fixedText = fixedText.replace(/,\s*([}\]])/g, '$1'); // Remove trailing commas
//           fixedText = fixedText.replace(/"Week 7\+:"/g, '"Week 7+"'); // Fix malformed keys
//           fixedText = fixedText.replace(/}\s*}\s*}/g, '}'); // Remove duplicate closing braces
          
//           // Count and balance braces
//           const openBraces = (fixedText.match(/\{/g) || []).length;
//           const closeBraces = (fixedText.match(/\}/g) || []).length;
//           const openBrackets = (fixedText.match(/\[/g) || []).length;
//           const closeBrackets = (fixedText.match(/\]/g) || []).length;
          
//           // Add missing closing brackets/braces
//           for (let i = 0; i < openBrackets - closeBrackets; i++) {
//             fixedText += ']';
//           }
//           for (let i = 0; i < openBraces - closeBraces; i++) {
//             fixedText += '}';
//           }
          
//           return JSON.parse(fixedText);
//         } catch (parseError3) {
//           try {
//             // Attempt 4: Extract and reconstruct strategies manually
//             const strategiesRegex = /"priorityStrategies"\s*:\s*\[([\s\S]*?)\]\s*,\s*"estimatedROI"/;
//             const strategiesMatch = text.match(strategiesRegex);
            
//             if (strategiesMatch) {
//               // Extract individual strategy objects
//               const strategiesText = strategiesMatch[1];
//               const strategyObjects = [];
              
//               // Split by strategy boundaries (look for "name" field)
//               const strategyMatches = strategiesText.match(/\{[^{}]*"name"[\s\S]*?(?=\{[^{}]*"name"|$)/g);
              
//               if (strategyMatches) {
//                 strategyMatches.forEach(strategyText => {
//                   try {
//                     // Clean up individual strategy
//                     let cleanStrategy = strategyText.trim();
//                     if (!cleanStrategy.endsWith('}')) {
//                       cleanStrategy += '}';
//                     }
                    
//                     // Fix common issues in strategy text
//                     cleanStrategy = cleanStrategy.replace(/,\s*}/g, '}');
//                     cleanStrategy = cleanStrategy.replace(/"Week 7\+:"/g, '"Week 7+"');
                    
//                     const strategy = JSON.parse(cleanStrategy);
//                     strategyObjects.push(strategy);
//                   } catch (e) {
//                     console.warn('Failed to parse individual strategy:', e.message);
//                   }
//                 });
//               }
              
//               if (strategyObjects.length > 0) {
//                 return {
//                   priorityStrategies: strategyObjects,
//                   keyFindings: {
//                     temperatureControl: "Extracted from partial response",
//                     energyPatterns: "Extracted from partial response",
//                     phaseImbalance: "Extracted from partial response",
//                     anomalies: "Extracted from partial response",
//                     idleTime: "Extracted from partial response"
//                   },
//                   estimatedROI: {
//                     monthlyKwhSaved: strategyObjects.reduce((sum, s) => sum + parseFloat(s.metrics?.powerSaved?.replace(/[^0-9.]/g, '') || 0), 0) * 30,
//                     monthlyCostSaved: strategyObjects.reduce((sum, s) => sum + parseFloat(s.metrics?.costSaved?.replace(/[^0-9.]/g, '') || 0), 0) * 30,
//                     co2ReductionKg: strategyObjects.reduce((sum, s) => sum + parseFloat(s.metrics?.co2Reduced?.replace(/[^0-9.]/g, '') || 0), 0) * 30,
//                     paybackPeriod: "2-3 months"
//                   }
//                 };
//               }
//             }
//             throw new Error('No valid strategies found');
//           } catch (parseError4) {
//             console.error('All parsing attempts failed, using fallback');
//             return this.generateFallbackOptimization(dateWiseMetrics);
//           }
//         }
//       }
//     }
//   }

//   generateFallbackOptimization(dateWiseMetrics, machineConfig = {}) {
//     const dates = Object.keys(dateWiseMetrics);
    
//     if (dates.length === 0) {
//       return this.getDefaultStructure();
//     }

//     // Analyze multiple days for comprehensive insights
//     const allMetrics = dates.map(date => dateWiseMetrics[date]);
//     const avgTemp = allMetrics.reduce((sum, m) => sum + (m?.temperature?.avgTemp || 660), 0) / allMetrics.length;
//     const maxDeviation = Math.max(...allMetrics.map(m => m?.temperature?.avgDeviation || 0));
//     const avgPhaseImbalance = allMetrics.reduce((sum, m) => sum + (m?.phase?.imbalancePercent || 0), 0) / allMetrics.length;
//     const totalEnergySpikes = allMetrics.reduce((sum, m) => sum + (m?.energy?.spikeCount || 0), 0);
//     const avgOscillation = allMetrics.reduce((sum, m) => sum + (m?.temperature?.oscillationAmplitude || 0), 0) / allMetrics.length;
    
//     // Get phase current values for detailed analysis
//     const sampleMetrics = dateWiseMetrics[dates[0]];
//     const ph1Current = sampleMetrics?.phase?.avgPH1 || 45;
//     const ph2Current = sampleMetrics?.phase?.avgPH2 || 42;
//     const ph3Current = sampleMetrics?.phase?.avgPH3 || 44;
//     const maxTemp = sampleMetrics?.temperature?.max || 670;
//     const minTemp = sampleMetrics?.temperature?.min || 650;
//     const totalEnergy = sampleMetrics?.energy?.total || 2400;

//     const strategies = [];

//     // Strategy 1: Temperature Control (if deviation > 3°C)
//     if (maxDeviation > 3 || avgOscillation > 20) {
//       const dailyPowerSaved = Math.round(maxDeviation * 35 + avgOscillation * 8);
//       const dailyCostSaved = dailyPowerSaved * 10; // ₹10/kWh rate
//       const dailyCO2Reduced = Math.round(dailyPowerSaved * 0.62 * 100) / 100; // 0.62 kg CO2/kWh
//       const powerReduction = Math.min((dailyPowerSaved / totalEnergy) * 100, 25).toFixed(1);
//       const efficiencyIncrease = Math.min(powerReduction * 0.8, 20).toFixed(1); // Efficiency increase is typically 80% of energy reduction
      
//       strategies.push({
//         name: "Enhanced Temperature Control",
//         performanceTag: "Temperature Stability",
//         efficiencyGain: `+${efficiencyIncrease}%`,
//         description: `Advanced temperature control optimization for maximum efficiency`,
//         metrics: {
//           powerSaved: `${dailyPowerSaved} kWh/day`,
//           costSaved: `₹${dailyCostSaved}/day`,
//           co2Reduced: `${dailyCO2Reduced} kg/day`
//         },
//         strategyMetrics: {
//           powerReduction: `${powerReduction}%`,
//           co2ReductionYearly: `${Math.round(dailyCO2Reduced * 365)} kg`,
//           costSavingsYearly: `₹${Math.round(dailyCostSaved * 365)} /yr`,
//           implementationWeeks: "4 weeks",
//           efficiency: `+${efficiencyIncrease}%`
//         },
//         strategyDetails: `• Implement advanced PID controller tuning for precise temperature control\n• Deploy predictive algorithms to reduce ${maxDeviation.toFixed(1)}°C temperature deviation\n• Optimize thermal mass and insulation for improved heat retention\n• Enable real-time monitoring and automatic setpoint adjustments`,
//         strategyImpact: "Full financial and sustainability benefits achieved within 4 weeks with minimal operational disruption.",
//         phaseDetails: {
//           phase1: {
//             weekLabel: "Week 0-1",
//             mainOutcome: "Baseline learning",
//             operationalImpact: "No disruption",
//             checklist: [
//               {
//                 task: "Document temperature control",
//                 description: `Record ${avgTemp.toFixed(1)}°C patterns`,
//                 completed: false
//               }
//             ]
//           },
//           phase2: {
//             weekLabel: "Week 1-2",
//             mainOutcome: "Controlled optimization",
//             operationalImpact: "Minor changes",
//             checklist: [
//               {
//                 task: "Deploy predictive algorithms",
//                 description: `Reduce ${maxDeviation.toFixed(1)}°C deviation`,
//                 completed: false
//               }
//             ]
//           },
//           phase3: {
//             weekLabel: "Week 2-3",
//             mainOutcome: "Enhanced efficiency",
//             operationalImpact: "Minimal impact",
//             checklist: [
//               {
//                 task: "Optimize thermal mass",
//                 description: "Improve heat retention",
//                 completed: false
//               }
//             ]
//           },
//           phase4: {
//             weekLabel: "Week 3-4",
//             mainOutcome: "Full optimization",
//             operationalImpact: "Maximum savings",
//             checklist: [
//               {
//                 task: "Activate predictive control",
//                 description: "Enable ML optimization",
//                 completed: false
//               }
//             ]
//           }
//         }
//       });
//     }

//     // Strategy 2: Phase Balance (if imbalance > 5%)
//     if (avgPhaseImbalance > 5) {
//       const dailyPowerSaved = Math.round(avgPhaseImbalance * 12 + (avgPhaseImbalance > 15 ? 50 : 20));
//       const dailyCostSaved = dailyPowerSaved * 10; // ₹10/kWh rate
//       const dailyCO2Reduced = Math.round(dailyPowerSaved * 0.62 * 100) / 100; // 0.62 kg CO2/kWh
//       const powerReduction = Math.min((dailyPowerSaved / totalEnergy) * 100, 30).toFixed(1);
//       const efficiencyIncrease = Math.min(powerReduction * 0.75, 22).toFixed(1); // Efficiency increase for phase balancing
      
//       strategies.push({
//         name: "Phase Load Balancing",
//         performanceTag: avgPhaseImbalance > 15 ? "Highest Savings" : "High Impact",
//         efficiencyGain: `+${efficiencyIncrease}%`,
//         description: `Optimize electrical load distribution for balanced power consumption`,
//         metrics: {
//           powerSaved: `${dailyPowerSaved} kWh/day`,
//           costSaved: `₹${dailyCostSaved}/day`,
//           co2Reduced: `${dailyCO2Reduced} kg/day`
//         },
//         strategyMetrics: {
//           powerReduction: `${powerReduction}%`,
//           co2ReductionYearly: `${Math.round(dailyCO2Reduced * 365)} kg`,
//           costSavingsYearly: `₹${Math.round(dailyCostSaved * 365)} /yr`,
//           implementationWeeks: "3 weeks",
//           efficiency: `+${efficiencyIncrease}%`
//         },
//         strategyDetails: `• Redistribute electrical loads across all three phases for optimal balance\n• Implement dynamic load switching to maintain <5% phase imbalance\n• Install phase monitoring systems for real-time load tracking\n• Optimize motor and heater connections for balanced power consumption`,
//         strategyImpact: "Full financial and sustainability benefits achieved within 3 weeks with minimal operational disruption.",
//         phaseDetails: {
//           phase1: {
//             weekLabel: "Week 0-1",
//             mainOutcome: "Baseline learning",
//             operationalImpact: "No disruption",
//             checklist: [
//               {
//                 task: "Document phase patterns",
//                 description: `Record ${avgPhaseImbalance.toFixed(1)}% imbalance`,
//                 completed: false
//               }
//             ]
//           },
//           phase2: {
//             weekLabel: "Week 1-2",
//             mainOutcome: "Load redistribution",
//             operationalImpact: "Minor adjustments",
//             checklist: [
//               {
//                 task: "Redistribute loads",
//                 description: `Target <5% threshold`,
//                 completed: false
//               }
//             ]
//           },
//           phase3: {
//             weekLabel: "Week 2-3",
//             mainOutcome: "Automated balancing",
//             operationalImpact: "Improved efficiency",
//             checklist: [
//               {
//                 task: "Dynamic load switching",
//                 description: "Real-time monitoring",
//                 completed: false
//               }
//             ]
//           },
//           phase4: {
//             weekLabel: "Week 3-4",
//             mainOutcome: "Full optimization",
//             operationalImpact: "Maximum efficiency",
//             checklist: [
//               {
//                 task: "Predictive balancing",
//                 description: "AI-driven optimization",
//                 completed: false
//               }
//             ]
//           }
//         }
//       });
//     }

//     // Ensure minimum 1 strategy
//     if (strategies.length === 0) {
//       strategies.push({
//         name: "Heater Optimization",
//         performanceTag: "Efficiency Booster",
//         efficiencyGain: "+12.5%",
//         description: `Intelligent heater control for optimal energy usage`,
//         metrics: {
//           powerSaved: "300 kWh/day",
//           costSaved: "₹1200/day",
//           co2Reduced: "246 kg/day"
//         },
//         strategyMetrics: {
//           powerReduction: "12.5%",
//           co2ReductionYearly: "89790 kg",
//           costSavingsYearly: "₹438000 /yr",
//           implementationWeeks: "3 weeks",
//           efficiency: "+10%"
//         },
//         strategyDetails: `• Optimize heater firing patterns for consistent temperature control\n• Implement predictive heating based on production schedules\n• Reduce heater cycling frequency to minimize energy waste\n• Enable smart shutdown during idle periods to save energy`,
//         strategyImpact: "Full financial and sustainability benefits achieved within 3 weeks with minimal operational disruption.",
//         phaseDetails: {
//           phase1: {
//             weekLabel: "Week 0-1",
//             mainOutcome: "Baseline learning",
//             operationalImpact: "No disruption",
//             checklist: [
//               {
//                 task: "Analyze firing patterns",
//                 description: "Document efficiency",
//                 completed: false
//               }
//             ]
//           },
//           phase2: {
//             weekLabel: "Week 1-2",
//             mainOutcome: "Controlled optimization",
//             operationalImpact: "Smoother operation",
//             checklist: [
//               {
//                 task: "Optimize firing control",
//                 description: "Reduce cycling",
//                 completed: false
//               }
//             ]
//           },
//           phase3: {
//             weekLabel: "Week 2-3",
//             mainOutcome: "Enhanced efficiency",
//             operationalImpact: "Stable patterns",
//             checklist: [
//               {
//                 task: "Predictive firing",
//                 description: "Thermal forecasting",
//                 completed: false
//               }
//             ]
//           },
//           phase4: {
//             weekLabel: "Week 3-4",
//             mainOutcome: "Full optimization",
//             operationalImpact: "Maximum efficiency",
//             checklist: [
//               {
//                 task: "Continuous optimization",
//                 description: "Real-time improvements",
//                 completed: false
//               }
//             ]
//           }
//         }
//       });
//     }

//     return {
//       priorityStrategies: strategies.slice(0, 2),
//       keyFindings: {
//         temperatureControl: `Temperature ${avgTemp.toFixed(1)}°C with ${maxDeviation.toFixed(1)}°C deviation`,
//         energyPatterns: `${totalEnergySpikes} spikes above ${(totalEnergy/24).toFixed(1)}kWh/hour`,
//         phaseImbalance: `PH1=${ph1Current.toFixed(1)}A, PH2=${ph2Current.toFixed(1)}A, PH3=${ph3Current.toFixed(1)}A (${avgPhaseImbalance.toFixed(1)}% imbalance)`,
//         anomalies: `Temperature range ${minTemp}°C-${maxTemp}°C`,
//         idleTime: `Heater optimization potential identified`
//       },
//       estimatedROI: {
//         monthlyKwhSaved: Math.round((maxDeviation * 45 + avgPhaseImbalance * 18) * 30),
//         monthlyCostSaved: Math.round((maxDeviation * 180 + avgPhaseImbalance * 72) * 30),
//         co2ReductionKg: Math.round((maxDeviation * 5.4 + avgPhaseImbalance * 2.2) * 30),
//         paybackPeriod: avgPhaseImbalance > 15 || maxDeviation > 8 ? "1-2 months" : "2-3 months"
//       }
//     };
//   }

//   getDefaultStructure() {
//     return {
//       priorityStrategies: [
//         {
//           name: "Data Setup",
//           performanceTag: "Setup Required",
//           efficiencyGain: "0%",
//           description: "Establish monitoring system",
//           metrics: {
//             powerSaved: "0 kWh",
//             costSaved: "₹0",
//             co2Reduced: "0 kg"
//           },
//           strategyMetrics: {
//             powerReduction: "0%",
//             co2ReductionYearly: "0K kg",
//             costSavingsYearly: "₹0L /yr",
//             implementationWeeks: "1 week",
//             efficiency: "0%"
//           },
//           strategyDetails: "Setup data collection",
//           strategyImpact: "Full monitoring system established within 1 week with no operational disruption.",
//           phaseDetails: {
//             phase1: {
//               weekLabel: "Week 0-1",
//               mainOutcome: "Setup complete",
//               operationalImpact: "No disruption",
//               checklist: [
//                 {
//                   task: "Install sensors",
//                   description: "Deploy monitoring",
//                   completed: false
//                 }
//               ]
//             },
//             phase2: {
//               weekLabel: "Week 1-2",
//               mainOutcome: "Data flowing",
//               operationalImpact: "Monitoring active",
//               checklist: [
//                 {
//                   task: "Validate data",
//                   description: "Check accuracy",
//                   completed: false
//                 }
//               ]
//             },
//             phase3: {
//               weekLabel: "Week 2-3",
//               mainOutcome: "Analysis ready",
//               operationalImpact: "Insights available",
//               checklist: [
//                 {
//                   task: "Generate insights",
//                   description: "Analyze patterns",
//                   completed: false
//                 }
//               ]
//             },
//             phase4: {
//               weekLabel: "Week 3-4",
//               mainOutcome: "Optimization ready",
//               operationalImpact: "Ready for improvements",
//               checklist: [
//                 {
//                   task: "Plan optimization",
//                   description: "Strategy development",
//                   completed: false
//                 }
//               ]
//             }
//           }
//         }
//       ],
//       keyFindings: {
//         temperatureControl: "No data available",
//         energyPatterns: "Requires operational data",
//         phaseImbalance: "Needs electrical measurements",
//         anomalies: "Requires baseline data",
//         idleTime: "Needs production schedule"
//       },
//       estimatedROI: {
//         monthlyKwhSaved: 0,
//         monthlyCostSaved: 0,
//         co2ReductionKg: 0,
//         paybackPeriod: "TBD"
//       }
//     };
//   }
// }

// export const getOptimizationAnalysis = async (req, res) => {
//   let influxData, dateWiseMetrics;
  
//   try {
//     const influxQuery = `
//       from(bucket: "69158471b2cd8098891d7228")
//       |> range(start: -86d) 
//       |> filter(fn: (r) => r["_measurement"] == "energy")
//       |> filter(fn: (r) => r["assetId"] == "69158611b2cd8098891d738d")
//       |> filter(fn: (r) => r["companyId"] == "69158471b2cd8098891d7228")
//       |> pivot(rowKey: ["_time", "assetId", "companyId"], columnKey: ["_field"], valueColumn: "_value")
//     `;
    
//     influxData = await queryData(",", influxQuery);
  
//     if (!influxData || influxData.length === 0) {
//       return res.status(404).json({
//         success: false,
//         message: 'No furnace data found for optimization analysis'
//       });
//     }
    
//     dateWiseMetrics = calculateInfluxFurnaceMetrics(influxData);
//     console.log('🔧 Optimization metrics calculated:', Object.keys(dateWiseMetrics).length, 'days');
    
//     const machineConfig = {
//       // targetTemp: 660,
//       // ratedPower: '500 kW',
//       // mode: 'Continuous'
//     };

//     const analyzer = new OptimizationAnalyzer("gpt-oss:latest");
//     const optimizationData = await analyzer.analyzeMetrics(dateWiseMetrics, machineConfig);

//     const formattedResponse = {
//       optimization: optimizationData,
//       metadata: {
//         timestamp: new Date().toISOString(),
//         recordCount: influxData.length,
//         dateWiseMetrics: dateWiseMetrics,
//         datesAnalyzed: Object.keys(dateWiseMetrics),
//         analysisModel: 'gpt-oss:latest',
//         machineConfig: machineConfig
//       }
//     };

//     return res.status(200).json({
//       success: true,
//       message: 'Energy optimization analysis completed successfully',
//       data: formattedResponse
//     });

//   } catch (error) {
//     console.error('Energy optimization analysis error:', error);
    
//     const analyzer = new OptimizationAnalyzer();
//     const fallbackOptimization = analyzer.generateFallbackOptimization(dateWiseMetrics || {});
    
//     return res.status(200).json({
//       success: true,
//       message: 'Energy optimization metrics calculated successfully (AI analysis unavailable)',
//       data: {
//         optimization: fallbackOptimization,
//         metadata: {
//           recordCount: influxData?.length || 0,
//           dateWiseMetrics: dateWiseMetrics,
//           datesAnalyzed: Object.keys(dateWiseMetrics || {}),
//           timestamp: new Date().toISOString(),
//           analysisModel: 'fallback-calculated-metrics'
//         }
//       }
//     });
//   }
// };