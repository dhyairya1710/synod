import React, { useState, useRef, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { Cpu, Image as ImageIcon, Code, PenTool, LayoutDashboard, Copy, Terminal as TerminalIcon, Check } from 'lucide-react';
import type { Tool, Message } from '../types';
import { determineToolsToTry } from '../utils/routing';
import './TaskIntake.css';

interface TaskIntakeProps {
  tools: Tool[];
  config: Record<string, string>;
  messages: Message[];
  onUpdateMessages: (updater: (prev: Message[]) => Message[]) => void;
  updateConfig: (updates: Record<string, string>) => void;
  projectPath?: string;
}

const CodeBlock = ({ node, inline, className, children, ...props }: any) => {
  const [copied, setCopied] = useState(false);
  const [ran, setRan] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const match = /language-(\w+)/.exec(className || '');
  const language = match ? match[1] : '';
  const codeString = String(children).replace(/\n$/, '');
  const isLong = codeString.split('\n').length > 25;

  const [commandString, setCommandString] = useState(codeString);
  const [execStatus, setExecStatus] = useState<'IDLE' | 'RUNNING' | 'SUCCESS' | 'FAILED'>('IDLE');

  const handleCopy = () => {
    navigator.clipboard.writeText(codeString);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleRun = () => {
    window.dispatchEvent(new CustomEvent('run-in-terminal', { detail: codeString }));
    setRan(true);
    setTimeout(() => setRan(false), 2000);
  };

  const handleAgentApprove = () => {
    setExecStatus('RUNNING');
    window.dispatchEvent(new CustomEvent('agent-approve', { detail: commandString }));
  };

  if (language === 'agent-execute') {
    return (
      <div className="rounded-2xl overflow-hidden mt-3 glass-panel" style={{ border: '1px solid rgba(122,158,120,0.25)', boxShadow: '0 4px 20px rgba(0,0,0,0.30)' }}>
        <div className="flex items-center justify-between px-4 py-2.5" style={{ borderBottom: '1px solid var(--border-glass)', background: 'rgba(0,0,0,0.2)' }}>
          <div className="flex items-center gap-2">
            <span style={{ fontSize: 12 }}>⚡</span>
            <span className="text-[9px] font-semibold tracking-[0.11em] uppercase" style={{ color: 'var(--accent-color)', fontFamily: 'var(--font-mono)' }}>AGENT EXECUTION CARD</span>
          </div>
          <span className={`text-[8px] font-semibold px-2 py-0.5 rounded-full tracking-wider ${execStatus === 'RUNNING' ? 'animate-pulse' : ''}`}
                style={{
                  background: execStatus === 'RUNNING' ? 'rgba(216,171,100,0.2)' : execStatus === 'SUCCESS' ? 'rgba(122,158,120,0.2)' : 'rgba(255,255,255,0.06)',
                  color: execStatus === 'RUNNING' ? 'var(--accent-color)' : execStatus === 'SUCCESS' ? 'var(--success-color)' : 'var(--text-dim)',
                  fontFamily: 'var(--font-mono)'
                }}>
            {execStatus === 'RUNNING' ? 'RUNNING...' : execStatus === 'SUCCESS' ? 'SUCCESS' : 'REQUIRES APPROVAL'}
          </span>
        </div>
        <div className="px-4 py-3">
          <textarea
            value={commandString}
            onChange={(e) => setCommandString(e.target.value)}
            rows={Math.min(6, commandString.split('\n').length)}
            className="w-full font-mono text-[11px] px-3 py-2.5 rounded-xl mb-3 outline-none resize-y"
            style={{ background: 'var(--bg-elevated)', color: '#E8E0D0', border: '1px solid var(--border-glass)', fontFamily: 'var(--font-mono)' }}
          />
          <div className="flex gap-2">
            <button
              onClick={handleAgentApprove}
              disabled={execStatus === 'RUNNING'}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-semibold tracking-[0.07em] transition-all hover:scale-[1.02] active:scale-95 shadow-sm"
              style={{
                background: 'rgba(122,158,120,0.15)',
                border: '1px solid rgba(122,158,120,0.30)',
                color: 'var(--success-color)',
              }}
            >
              <Check size={12} className={execStatus === 'RUNNING' ? 'animate-spin' : ''} />
              <span>APPROVE & RUN</span>
            </button>
            <button
              onClick={() => {
                 window.dispatchEvent(new CustomEvent('agent-dismiss'));
              }}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-semibold tracking-[0.07em] transition-all hover:scale-[1.02] active:scale-95"
              style={{
                background: 'rgba(198,104,67,0.12)',
                border: '1px solid rgba(198,104,67,0.25)',
                color: 'var(--error-color)',
              }}
            >
              <span>×</span>
              DISMISS
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!inline && match) {
    return (
      <div className="rounded-2xl overflow-hidden mt-3 relative glass-panel" style={{ background: 'var(--bg-elevated)' }}>
        <div
          className="flex items-center justify-between px-4 py-2"
          style={{ borderBottom: '1px solid var(--border-glass)' }}
        >
          <span className="text-[9px] tracking-[0.06em] uppercase font-mono" style={{ color: 'var(--accent-color)' }}>{language}</span>
          <div className="flex gap-1.5">
            <button
              onClick={handleCopy}
              className="text-[8px] font-semibold tracking-[0.07em] px-2 py-1 rounded-lg transition-all hover:scale-105 active:scale-95 flex items-center gap-1"
              style={{ background: 'rgba(255,255,255,0.05)', color: copied ? 'var(--success-color)' : 'var(--text-dim)' }}
            >
              {copied ? <Check size={10} className="animate-pulse" /> : <Copy size={10} />}
              <span>{copied ? 'COPIED' : 'COPY'}</span>
            </button>
            <button
              onClick={handleRun}
              className="text-[8px] font-semibold tracking-[0.07em] px-2 py-1 rounded-lg transition-all hover:scale-105 active:scale-95 flex items-center gap-1"
              style={{ background: 'rgba(255,255,255,0.05)', color: ran ? 'var(--success-color)' : 'var(--text-dim)' }}
            >
              <TerminalIcon size={10} />
              <span>{ran ? 'SENT TO TERM' : 'RUN IN TERMINAL'}</span>
            </button>
            {isLong && (
              <button
                onClick={() => setCollapsed(!collapsed)}
                className="text-[8px] font-semibold tracking-[0.07em] px-2 py-1 rounded-lg transition-all hover:scale-105 active:scale-95"
                style={{ background: 'rgba(255,255,255,0.05)', color: 'var(--text-dim)' }}
              >
                {collapsed ? 'EXPAND' : 'COLLAPSE'}
              </button>
            )}
          </div>
        </div>
        <div style={{ maxHeight: collapsed ? '150px' : 'none', overflow: 'hidden', position: 'relative' }}>
          <SyntaxHighlighter
            style={vscDarkPlus}
            language={language}
            PreTag="div"
            customStyle={{ margin: 0, padding: '1rem', fontSize: '11px', fontFamily: 'var(--font-mono)', background: 'transparent' }}
            showLineNumbers={true}
            {...props}
          >
            {codeString}
          </SyntaxHighlighter>
          {collapsed && (
            <div className="absolute bottom-0 left-0 right-0 h-16 pointer-events-none" style={{ background: 'linear-gradient(transparent, var(--bg-elevated))' }}></div>
          )}
        </div>
      </div>
    );
  }
  return (
    <code className={className} style={inline ? { background: 'rgba(255,255,255,0.05)', padding: '0.1rem 0.3rem', borderRadius: '4px', fontFamily: 'var(--font-mono)', fontSize: '0.85em' } : {}} {...props}>
      {children}
    </code>
  );
};

const MessageItem = React.memo(({ msg, isStreaming, isExecuting, getSpecialtyIcon }: { msg: Message, isStreaming: boolean, isExecuting: boolean, getSpecialtyIcon: (s: string) => any }) => {
  return (
    <motion.div
      className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} ${isStreaming ? 'opacity-80' : ''}`}
      initial={{ opacity: 0, y: 20, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 400, damping: 25 }}
    >
      {msg.role === 'user' ? (
        <div
          className="max-w-[72%] px-4 py-3 rounded-2xl rounded-br-md text-[13px] leading-relaxed"
          style={{
            background: 'var(--bg-glass-hover)',
            border: `1px solid var(--border-glass-hover)`,
            color: 'var(--text-main)',
            boxShadow: '0 4px 16px rgba(0,0,0,0.24)',
          }}
        >
          {msg.content}
        </div>
      ) : msg.role === 'assistant' ? (
        <div
          className="max-w-[84%] rounded-2xl rounded-bl-md overflow-hidden"
          style={{
            background: 'var(--bg-glass)',
            border: `1px solid var(--border-glass)`,
            boxShadow: '0 4px 20px rgba(0,0,0,0.22)',
          }}
        >
          {msg.tool && (
            <div
              className="flex items-center gap-2 px-4 py-2"
              style={{ borderBottom: `1px solid var(--border-glass)` }}
            >
              <span style={{ fontSize: 12 }}>{getSpecialtyIcon(msg.tool.specialty)}</span>
              <span className="text-[8px] font-semibold tracking-[0.11em]" style={{ color: 'var(--text-dim)' }}>
                {msg.tool.specialty.toUpperCase()}
              </span>
              <span
                className="text-[8px] px-1.5 py-0.5 rounded"
                style={{ background: 'rgba(255,255,255,0.04)', color: 'var(--text-dim)', fontFamily: 'var(--font-mono)' }}
              >
                {msg.tool.name}
              </span>
            </div>
          )}
          <div className="px-4 py-3 text-[13px] leading-relaxed" style={{ color: 'var(--text-main)' }}>
            {msg.content === '...' && isExecuting ? (
              <div className="flex gap-1 items-center h-4">
                <div className="w-1 h-1 rounded-full bg-current animate-bounce"></div>
                <div className="w-1 h-1 rounded-full bg-current animate-bounce" style={{ animationDelay: '0.1s' }}></div>
                <div className="w-1 h-1 rounded-full bg-current animate-bounce" style={{ animationDelay: '0.2s' }}></div>
              </div>
            ) : (
              <div className="markdown-body">
                <ReactMarkdown components={{ code: CodeBlock }}>
                  {msg.content.replace(/<execute>([\s\S]*?)<\/execute>/g, '\n```agent-execute\n$1\n```\n')}
                </ReactMarkdown>
              </div>
            )}
          </div>
        </div>
      ) : msg.role === 'system' ? (
        <div
          className="text-[10px] px-3 py-2 rounded-xl leading-relaxed mx-1"
          style={{ fontFamily: 'var(--font-mono)', background: 'rgba(255,255,255,0.02)', color: 'var(--text-dim)', border: `1px solid var(--border-glass)` }}
        >
          <ReactMarkdown components={{ code: CodeBlock }}>
            {msg.content}
          </ReactMarkdown>
        </div>
      ) : null}
    </motion.div>
  );
});

export function TaskIntake({ tools, config, messages, onUpdateMessages, updateConfig, projectPath }: TaskIntakeProps) {
  const [prompt, setPrompt] = useState('');
  const [isExecuting, setIsExecuting] = useState(false);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [activeReqId, setActiveReqId] = useState<string | null>(null);
  const [bossAiOverride, setBossAiOverride] = useState('');
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [fileSearchQuery, setFileSearchQuery] = useState<string | null>(null);
  const [selectedFileIdx, setSelectedFileIdx] = useState(0);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (window.electronAPI) {
      window.electronAPI.listWorkspaceFiles(projectPath).then(files => {
        if (files) setWorkspaceFiles(files);
      }).catch(console.error);
    }
  }, [projectPath]);

  const filteredFiles = useMemo(() => {
    if (fileSearchQuery === null) return [];
    const q = fileSearchQuery.toLowerCase();
    return workspaceFiles.filter(f => f.toLowerCase().includes(q)).slice(0, 8);
  }, [fileSearchQuery, workspaceFiles]);

  const handleInputChange = (val: string, cursor: number) => {
    setPrompt(val);
    const textBeforeCursor = val.slice(0, cursor);
    const atMatch = textBeforeCursor.match(/@([\w./\-]*)$/);

    if (atMatch) {
      setFileSearchQuery(atMatch[1]);
      setSelectedFileIdx(0);
    } else {
      setFileSearchQuery(null);
    }
  };

  const insertFileMention = (filePath: string) => {
    if (fileSearchQuery === null) return;
    const lastAtIdx = prompt.lastIndexOf('@' + fileSearchQuery);
    if (lastAtIdx !== -1) {
      const newPrompt = prompt.slice(0, lastAtIdx) + `@${filePath} ` + prompt.slice(lastAtIdx + 1 + fileSearchQuery.length);
      setPrompt(newPrompt);
    }
    setFileSearchQuery(null);
  };

  const [autoScroll, setAutoScroll] = useState(true);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const isAtBottom = el.scrollHeight - el.scrollTop <= el.clientHeight + 10;
    setAutoScroll(isAtBottom);
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    setAutoScroll(true);
  };

  useEffect(() => {
    if (autoScroll) {
      scrollToBottom();
    }
  }, [messages, autoScroll]);

  const handleExecuteRef = useRef<any>(null);
  const messagesRef = useRef<Message[]>([]);

  useEffect(() => {
    handleExecuteRef.current = handleExecute;
    messagesRef.current = messages;
  });

  useEffect(() => {
    const handleAgentApprove = async (e: Event) => {
      const customEvent = e as CustomEvent<string>;
      const command = customEvent.detail;

      const executionMsgId = crypto.randomUUID();
      const systemMsg = { id: executionMsgId, role: 'system' as const, content: `**[SYSTEM]** Executing approved command:\n\`\`\`bash\n${command}\n\`\`\`` };
      onUpdateMessages(prev => [...prev, systemMsg]);

      try {
          const { stdout, stderr, error } = await window.electronAPI!.executeAgentCommand(command);
          let outText = stdout;
          if (stderr) outText += '\n' + stderr;
          if (error) outText += '\nError: ' + error;
          if (!outText.trim()) outText = 'Command executed successfully with no output.';

          const nextPrompt = `[Execution Result for \`${command}\`]\n\`\`\`\n${outText}\n\`\`\``;
          if (handleExecuteRef.current) {
            handleExecuteRef.current(nextPrompt, [...messagesRef.current, systemMsg]);
          }
      } catch (err: any) {
          console.error('Agent execution failed', err);
          window.dispatchEvent(new CustomEvent('app-error', { detail: { message: `Execution failed: ${err.message}` } }));
      }
    };

    const handleAgentDismiss = () => {
      const dismissMsgId = crypto.randomUUID();
      const systemMsg = { id: dismissMsgId, role: 'system' as const, content: `**[SYSTEM]** User dismissed the proposed command.` };
      onUpdateMessages(prev => [...prev, systemMsg]);

      const nextPrompt = `[User Dismissed Command]\nThe command was not executed. Please adjust your approach or ask for clarification.`;
      if (handleExecuteRef.current) {
        handleExecuteRef.current(nextPrompt, [...messagesRef.current, systemMsg]);
      }
    };

    window.addEventListener('agent-approve', handleAgentApprove);
    window.addEventListener('agent-dismiss', handleAgentDismiss);
    return () => {
      window.removeEventListener('agent-approve', handleAgentApprove);
      window.removeEventListener('agent-dismiss', handleAgentDismiss);
    };
  }, []);

  const handleExecute = async (overridePrompt?: string, overrideHistory?: Message[]) => {
    const userPrompt = overridePrompt ?? prompt.trim();
    if (!userPrompt && !overrideHistory) return;
    
    const newUserMsgId = crypto.randomUUID();
    const newAiMsgId = crypto.randomUUID();
    
    let currentMessages = overrideHistory ?? messages;

    if (userPrompt) {
      if (!overridePrompt) {
        setPrompt('');
      }

      let enrichedUserPrompt = userPrompt;
      if (window.electronAPI) {
        const matches = Array.from(userPrompt.matchAll(/@([\w./\-]+)/g));
        if (matches.length > 0) {
          let attachments = '';
          for (const match of matches) {
            const filePath = match[1];
            try {
              const content = await window.electronAPI.readWorkspaceFile(filePath, projectPath);
              attachments += `\n\n--- [ATTACHED FILE: ${filePath}] ---\n\`\`\`\n${content}\n\`\`\`\n`;
            } catch {}
          }
          if (attachments) {
            enrichedUserPrompt += attachments;
          }
        }
      }

      const newUserMsg: Message = { id: newUserMsgId, role: 'user', content: enrichedUserPrompt };
      currentMessages = [...currentMessages, newUserMsg];
      onUpdateMessages(prev => [...prev, newUserMsg]);
    }
    
    setIsExecuting(true);

    try {
      const connectedTools = tools.filter(t => t.status === 'connected');

      if (connectedTools.length === 0) {
        onUpdateMessages(prev => [...prev, { id: newAiMsgId, role: 'assistant', content: 'NO CONNECTED WORKERS — CHECK SETTINGS.' }]);
        return;
      }

      const toolsToTry = determineToolsToTry(userPrompt, connectedTools, config, bossAiOverride);

      let success = false;
      let errorLogs: string[] = [];
      for (const tool of toolsToTry) {
          onUpdateMessages(prev => {
            const filtered = prev.filter(m => m.id !== newAiMsgId);
            return [...filtered, { id: newAiMsgId, role: 'assistant', content: '...', tool }];
          });

          try {
              const historyForApi = currentMessages.map(m => ({ role: m.role, content: m.content }));

              let result = '';
              let finalStreamedContent = '';
              if (tool.isHttp) {
                  if (!window.electronAPI) throw new Error('ELECTRON API NOT FOUND.');

                  await new Promise<void>((resolve, reject) => {
                      const reqId = crypto.randomUUID();
                      setStreamingMsgId(newAiMsgId);
                      setActiveReqId(reqId);
                      window.electronAPI!.offStreamChunk();
                      window.electronAPI!.offStreamEnd();

                      // Ref to store accumulated text so we never append inside prev => ...
                      const streamBuffer = { current: '' };
                      let lastUpdate = Date.now();

                      window.electronAPI!.onStreamChunk((resReqId, chunk) => {
                          if (resReqId === reqId) {
                              streamBuffer.current += chunk;
                              finalStreamedContent = streamBuffer.current;

                              const now = Date.now();
                              // Throttle updates to ~30ms to prevent React/Markdown rendering lag
                              if (now - lastUpdate > 30) {
                                lastUpdate = now;
                                onUpdateMessages(prev => {
                                    const msgs = [...prev];
                                    const idx = msgs.findIndex(m => m.id === newAiMsgId);
                                    if (idx !== -1) {
                                        msgs[idx].content = streamBuffer.current;
                                    }
                                    return msgs;
                                });
                              }
                          }
                      });

                      window.electronAPI!.onStreamEnd((resReqId, error) => {
                          if (resReqId === reqId) {
                              window.electronAPI!.offStreamChunk();
                              window.electronAPI!.offStreamEnd();
                              setStreamingMsgId(null);
                              setActiveReqId(null);

                              // Final sync to catch any remaining buffered text
                              onUpdateMessages(prev => {
                                const msgs = [...prev];
                                const idx = msgs.findIndex(m => m.id === newAiMsgId);
                                if (idx !== -1) {
                                    msgs[idx].content = streamBuffer.current;
                                }
                                return msgs;
                              });

                              if (error) {
                                  reject(new Error(error.startsWith('Error:') ? error.substring(7) : error));
                              } else {
                                  resolve();
                              }
                          }
                      });

                      window.electronAPI!.streamTool(tool, historyForApi, reqId);
                  });
              } else {
                  if (!window.electronAPI) throw new Error('ELECTRON API NOT FOUND.');
                  result = await window.electronAPI.executeTool(tool.command, tool.isHttp, historyForApi);

                  await new Promise(resolve => setTimeout(resolve, 300));

                  onUpdateMessages(prev => {
                     const filtered = prev.filter(m => m.id !== newAiMsgId);
                     return [...filtered, { id: newAiMsgId, role: 'assistant', content: result, tool }];
                  });
              }

              success = true;

              const finalContent = result || finalStreamedContent;
              const executeMatch = finalContent.match(/<execute>([\s\S]*?)<\/execute>/);

              if (executeMatch) {
                  const command = executeMatch[1].trim();
                  const autonomyMode = config.agentAutonomyMode || 'secure';

                  if (autonomyMode === 'full') {
                      const executionMsgId = crypto.randomUUID();
                      onUpdateMessages(prev => [...prev, { id: executionMsgId, role: 'system', content: `**[SYSTEM]** Executing autonomously:\n\`\`\`bash\n${command}\n\`\`\`` }]);

                      try {
                          const { stdout, stderr, error } = await window.electronAPI!.executeAgentCommand(command);
                          let outText = stdout;
                          if (stderr) outText += '\n' + stderr;
                          if (error) outText += '\nError: ' + error;
                          if (!outText.trim()) outText = 'Command executed successfully with no output.';

                          const nextPrompt = `[Execution Result for \`${command}\`]\n\`\`\`\n${outText}\n\`\`\``;

                          const newLoopHistory: Message[] = [
                              ...currentMessages,
                              { id: newAiMsgId, role: 'assistant', content: finalContent, tool },
                              { id: executionMsgId, role: 'system', content: `**[SYSTEM]** Executing autonomously:\n\`\`\`bash\n${command}\n\`\`\`` }
                          ];

                          setTimeout(() => {
                             handleExecute(nextPrompt, newLoopHistory);
                          }, 300);

                          return;
                      } catch (e: any) {
                           console.error('Auto-execution failed', e);
                           window.dispatchEvent(new CustomEvent('app-error', { detail: { message: `Auto-execution failed: ${e.message}` } }));
                      }
                  }
              }

              break;
          } catch (e: any) {
              console.warn(`${tool.name} failed:`, e.message);
              errorLogs.push(`- **${tool.name}**: ${e.message}`);
              if (e.message.includes('429')) {
                window.dispatchEvent(new CustomEvent('app-error', { detail: { message: `Rate limit (429) hit on ${tool.name}.` } }));
              }
          }
      }

      if (!success) {
          onUpdateMessages(prev => {
            const filtered = prev.filter(m => m.id !== newAiMsgId);
            return [...filtered, {
              id: newAiMsgId,
              role: 'assistant',
              content: `**Execution Failed.**\n\nAll available providers failed to complete the task:\n${errorLogs.join('\n')}`
            }];
          });
      }
    } finally {
      setIsExecuting(false);
    }
  };

  const getSpecialtyIcon = (specialty: string) => {
    switch (specialty) {
      case 'code': return <Code size={14} />;
      case 'images': return <ImageIcon size={14} />;
      case 'writing': return <PenTool size={14} />;
      case 'reasoning': return <LayoutDashboard size={14} />;
      default: return <Cpu size={14} />;
    }
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden relative">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-5 py-5 flex flex-col gap-4"
      >
        {messages.length === 0 && (
          <motion.div
            className="flex flex-col items-center justify-center flex-1 px-8 py-16 relative"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: "easeOut" }}
          >
            <div
              className="absolute inset-0 pointer-events-none"
              style={{
                background: 'radial-gradient(ellipse 55% 45% at 50% 50%, rgba(216,171,100,0.07) 0%, rgba(140,122,190,0.05) 50%, transparent 100%)',
              }}
            />
            <div style={{ fontFamily: 'var(--font-display)', fontSize: '1.5rem', color: 'var(--accent-color)' }}>
              SYNOD
            </div>
            <h1
              className="mt-6 text-center leading-[1.15]"
              style={{
                fontFamily: 'var(--font-serif)',
                fontSize: 'clamp(26px, 3.5vw, 36px)',
                color: 'var(--text-main)',
                maxWidth: 440,
                letterSpacing: '-0.01em',
              }}
            >
              What can I help you build?
            </h1>
            <p className="mt-3 text-center text-[12px] leading-relaxed" style={{ color: 'var(--text-dim)', maxWidth: 320 }}>
              Route tasks across specialist models, run commands, orchestrate your entire workflow.
            </p>
            <div className="flex flex-wrap gap-2 justify-center mt-7">
              {['Draft an agent plan', 'Analyze codebase', 'Write a script', 'Debug an error'].map(s => (
                <button
                  key={s}
                  onClick={() => setPrompt(s)}
                  className="px-4 py-2 rounded-full text-[10px] font-medium tracking-[0.04em] transition-all hover:scale-105 active:scale-95"
                  style={{
                    background: 'rgba(255,255,255,0.04)',
                    border: `1px solid var(--border-glass)`,
                    color: 'var(--text-dim)',
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </motion.div>
        )}
        <AnimatePresence initial={false}>
          {messages.map(msg => (
            <MessageItem
              key={msg.id}
              msg={msg}
              isStreaming={streamingMsgId === msg.id}
              isExecuting={isExecuting}
              getSpecialtyIcon={getSpecialtyIcon}
            />
          ))}
        </AnimatePresence>
        <div ref={messagesEndRef} />
      </div>

      {!autoScroll && (
        <div className="absolute bottom-[100px] left-1/2 -translate-x-1/2 z-50">
          <button
            onClick={scrollToBottom}
            className="px-4 py-1.5 rounded-full text-[10px] font-semibold tracking-wider flex items-center gap-2 transition-all hover:scale-105 active:scale-95 shadow-lg"
            style={{ background: 'var(--bg-glass)', border: '1px solid var(--border-glass)', color: 'var(--text-main)', backdropFilter: 'blur(10px)' }}
          >
            Scroll to bottom ↓
          </button>
        </div>
      )}

      <div className="px-4 pb-4 shrink-0 relative">
        <div
          className="relative rounded-3xl"
          style={{
            background: 'var(--bg-glass-hover)',
            border: `1px solid var(--border-glass-hover)`,
            backdropFilter: 'blur(20px)',
            boxShadow: '0 8px 40px rgba(0,0,0,0.35)',
          }}
        >
          {fileSearchQuery !== null && filteredFiles.length > 0 && (
            <div className="absolute bottom-full left-0 mb-2 w-64 rounded-2xl overflow-hidden fade-up z-40"
                 style={{ background: '#1E1A14', border: `1px solid var(--border-glass-hover)`, boxShadow: '0 12px 40px rgba(0,0,0,0.50)' }}>
              <div className="px-3 py-1.5 text-[8px] font-semibold tracking-[0.12em]" style={{ color: 'var(--text-dim)', borderBottom: `1px solid var(--border-glass)` }}>
                FILES
              </div>
              {filteredFiles.map((file, idx) => {
                const ext = file.includes('.') ? file.split('.').pop()?.toUpperCase() : 'FILE';
                return (
                  <button
                    key={file}
                    onClick={() => insertFileMention(file)}
                    className="flex items-center justify-between w-full px-3 py-2 text-left text-[11px] transition-colors"
                    style={{
                      fontFamily: 'var(--font-mono)',
                      color: idx === selectedFileIdx ? 'var(--text-main)' : 'var(--text-dim)',
                      background: idx === selectedFileIdx ? 'rgba(255,255,255,0.06)' : 'transparent'
                    }}
                  >
                    <div className="flex items-center gap-2 truncate">
                      <span style={{ color: 'var(--success-color)', fontSize: 9 }}>◈</span>
                      <span className="truncate">{file}</span>
                    </div>
                    <span className="text-[7px] font-semibold tracking-wider px-1.5 py-0.5 rounded border border-white/10 shrink-0 ml-2" style={{ background: 'rgba(255,255,255,0.05)', color: 'var(--accent-color)' }}>
                      {ext}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          <textarea
            placeholder="ENTER COMMAND OR TYPE @ TO MENTION A FILE..."
            value={prompt}
            onChange={e => handleInputChange(e.target.value, e.target.selectionStart)}
            onKeyDown={e => {
              if (fileSearchQuery !== null && filteredFiles.length > 0) {
                if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedFileIdx(prev => (prev + 1) % filteredFiles.length); return; }
                if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedFileIdx(prev => (prev - 1 + filteredFiles.length) % filteredFiles.length); return; }
                if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insertFileMention(filteredFiles[selectedFileIdx]); return; }
                if (e.key === 'Escape') { setFileSearchQuery(null); return; }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleExecute();
              }
            }}
            disabled={isExecuting}
            rows={2}
            className="w-full bg-transparent px-4 pt-4 pb-2 text-[12px] font-medium leading-relaxed resize-none outline-none"
            style={{
              color: 'var(--text-main)',
              fontFamily: 'var(--font-sans)',
              caretColor: 'var(--accent-color)',
            }}
          />
          <div className="flex items-center justify-between px-3 pb-3 gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <select
                value={bossAiOverride}
                onChange={e => setBossAiOverride(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl text-[9px] font-semibold tracking-[0.07em] outline-none"
                style={{ background: 'rgba(255,255,255,0.05)', border: `1px solid var(--border-glass)`, color: 'var(--text-dim)' }}
              >
                <option value="">AUTO (BOSS AI)</option>
                {tools.filter(t => t.status === 'connected').map(t => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <select
                value={config.agentAutonomyMode || 'secure'}
                onChange={e => updateConfig({ agentAutonomyMode: e.target.value })}
                className="px-2.5 py-1.5 rounded-xl text-[9px] font-semibold tracking-[0.07em] outline-none"
                style={{ background: config.agentAutonomyMode === 'full' ? 'rgba(198,104,67,0.12)' : 'rgba(255,255,255,0.05)', border: `1px solid ${config.agentAutonomyMode === 'full' ? 'rgba(198,104,67,0.25)' : 'var(--border-glass)'}`, color: config.agentAutonomyMode === 'full' ? 'var(--error-color)' : 'var(--text-dim)' }}
              >
                <option value="secure">🛡️ SECURE (ASK)</option>
                <option value="full">🚀 FULL AUTO</option>
              </select>
            </div>
            {isExecuting && activeReqId ? (
              <button
                onClick={() => window.electronAPI?.cancelStream(activeReqId)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[9px] font-semibold tracking-[0.09em] transition-all hover:scale-105 active:scale-95 shrink-0"
                style={{ background: 'rgba(198,104,67,0.12)', border: '1px solid rgba(198,104,67,0.25)', color: 'var(--error-color)' }}
              >
                <div className="w-2 h-2 rounded-sm bg-current"></div>
                STOP
              </button>
            ) : (
              <button
                onClick={() => handleExecute()}
                disabled={isExecuting || !prompt.trim()}
                className="flex items-center justify-center w-8 h-8 rounded-full transition-all hover:scale-110 active:scale-95 shrink-0"
                style={{
                  background: prompt.trim() ? 'var(--accent-color)' : 'rgba(255,255,255,0.07)',
                  color: prompt.trim() ? 'var(--bg-deep)' : 'var(--text-dim)',
                  opacity: isExecuting ? 0.5 : 1
                }}
              >
                {isExecuting ? <div className="w-3 h-3 rounded-full border-2 border-current border-t-transparent animate-spin"></div> : (
                  <svg width="13" height="13" viewBox="0 0 13 13" fill="none">
                    <path d="M6.5 11V2M6.5 2L2.5 6M6.5 2L10.5 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
