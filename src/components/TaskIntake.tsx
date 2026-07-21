import React, { useState, useRef, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import { Send, Cpu, Image as ImageIcon, Code, PenTool, LayoutDashboard, Plus } from 'lucide-react';
import type { Tool, Message } from '../types';
import './TaskIntake.css';

interface TaskIntakeProps {
  tools: Tool[];
  config: Record<string, string>;
  messages: Message[];
  onUpdateMessages: (updater: (prev: Message[]) => Message[]) => void;
}

export function TaskIntake({ tools, config, messages, onUpdateMessages }: TaskIntakeProps) {
  const [prompt, setPrompt] = useState('');
  const [isExecuting, setIsExecuting] = useState(false);
  const [bossAiOverride, setBossAiOverride] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const detectSpecialty = (text: string) => {
    const lower = text.toLowerCase();
    if (lower.includes('image') || lower.includes('draw') || lower.includes('generate a picture')) return 'images';
    if (lower.includes('code') || lower.includes('script') || lower.includes('debug')) return 'code';
    if (lower.includes('write') || lower.includes('essay') || lower.includes('blog')) return 'writing';
    if (lower.includes('plan') || lower.includes('think') || lower.includes('reason')) return 'reasoning';
    return 'write';
  };

  const executeCloudApi = async (tool: Tool, promptText: string) => {
    const apiKey = config[`${tool.id}_key`];
    if (!apiKey) throw new Error(`Missing API Key for ${tool.name}`);

    const userModel = config[`${tool.id}_model`];
    
    if (tool.id === 'gemini') {
      const geminiModel = userModel || 'gemini-1.5-flash';
      const url = `${tool.command}/v1beta/models/${geminiModel}:generateContent?key=${apiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }] }]
        })
      });
      if (!res.ok) {
        let errorDetail = res.statusText;
        try {
          const errJson = await res.json();
          errorDetail = JSON.stringify(errJson);
        } catch (e) {
          errorDetail = await res.text();
        }
        throw new Error(`Gemini API Error: ${errorDetail}`);
      }
      let data;
      try {
        data = await res.json();
      } catch (e) {
        throw new Error(`Gemini API Error: Invalid JSON response`);
      }
      return data.candidates?.[0]?.content?.parts?.[0]?.text || "No response generated.";
    } 
    
    let defaultModel = 'gpt-3.5-turbo';
    let url = `${tool.command}/chat/completions`;
    
    if (tool.id === 'openrouter') {
      defaultModel = 'meta-llama/llama-3.1-8b-instruct:free';
    } else if (tool.id === 'nim') {
      defaultModel = 'meta/llama3-8b-instruct';
    }
    
    const finalModel = userModel || defaultModel;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': window.location.href,
        'X-Title': 'Synod Web Client'
      },
      body: JSON.stringify({
        model: finalModel,
        messages: [{ role: 'user', content: promptText }]
      })
    });
    
    if (!res.ok) {
      let errorDetail = res.statusText;
      try {
        const errJson = await res.json();
        errorDetail = JSON.stringify(errJson);
      } catch (e) {
        errorDetail = await res.text();
      }
      throw new Error(`${tool.name} API Error: ${errorDetail}`);
    }
    let data;
    try {
      data = await res.json();
    } catch (e) {
      throw new Error(`${tool.name} API Error: Invalid JSON response`);
    }
    return data.choices?.[0]?.message?.content || "No response generated.";
  };

  const handleExecute = async () => {
    if (!prompt.trim()) return;
    
    const userPrompt = prompt.trim();
    const newUserMsgId = Date.now().toString();
    const newAiMsgId = (Date.now() + 1).toString();
    
    onUpdateMessages(prev => [...prev, { id: newUserMsgId, role: 'user', content: userPrompt }]);
    setPrompt('');
    setIsExecuting(true);

    const specialty = detectSpecialty(userPrompt);
    const connectedTools = tools.filter(t => t.status === 'connected');
    
    if (connectedTools.length === 0) {
      onUpdateMessages(prev => [...prev, { id: newAiMsgId, role: 'assistant', content: 'NO CONNECTED WORKERS — CHECK SETTINGS.' }]);
      setIsExecuting(false);
      return;
    }

    let primaryTool: Tool | undefined;
    if (bossAiOverride) {
      primaryTool = connectedTools.find(t => t.id === bossAiOverride);
    } else {
      if (config[specialty]) {
        primaryTool = connectedTools.find(t => t.id === config[specialty]);
      }
      if (!primaryTool) {
        const specialtyTools = connectedTools.filter(t => t.specialty === specialty);
        primaryTool = specialtyTools.length > 0 ? specialtyTools[0] : undefined;
      }
    }

    let toolsToTry: Tool[] = [];
    if (primaryTool) toolsToTry.push(primaryTool);
    
    const ollamaTool = connectedTools.find(t => t.id === 'ollama');
    if (ollamaTool && ollamaTool.id !== primaryTool?.id) {
        toolsToTry.push(ollamaTool);
    }

    for (const t of connectedTools) {
        if (!toolsToTry.find(used => used.id === t.id)) {
            toolsToTry.push(t);
        }
    }

    let success = false;
    for (const tool of toolsToTry) {
        onUpdateMessages(prev => {
          const filtered = prev.filter(m => m.id !== newAiMsgId);
          return [...filtered, { id: newAiMsgId, role: 'assistant', content: '...', tool }];
        });
        
        try {
            let result = '';
            if (tool.requiresKey) {
                result = await executeCloudApi(tool, userPrompt);
            } else {
                if (!window.electronAPI) throw new Error('ELECTRON API NOT FOUND.');
                result = await window.electronAPI.executeTool(tool.command, tool.isHttp, userPrompt);
            }
            
            await new Promise(resolve => setTimeout(resolve, 300));
            
            onUpdateMessages(prev => {
               const filtered = prev.filter(m => m.id !== newAiMsgId);
               return [...filtered, { id: newAiMsgId, role: 'assistant', content: result, tool }];
            });
            
            success = true;
            break; 
        } catch (e: any) {
            console.warn(`${tool.name} failed:`, e.message);
        }
    }

    if (!success) {
        onUpdateMessages(prev => {
          const filtered = prev.filter(m => m.id !== newAiMsgId);
          return [...filtered, { id: newAiMsgId, role: 'assistant', content: 'ALL CONNECTED WORKERS FAILED TO EXECUTE THE TASK.' }];
        });
    }
    
    setIsExecuting(false);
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
    <div className="task-intake chat-layout">
      <div className="chat-history output-pane glass-panel">
        {messages.length === 0 && (
          <div className="empty-chat-hint">AWAITING INPUT...</div>
        )}
        {messages.map(msg => (
          <div key={msg.id} className={`chat-message ${msg.role} animate-fade-in`}>
            {msg.role === 'assistant' && msg.tool && (
              <div className="routing-badge">
                {getSpecialtyIcon(msg.tool.specialty)}
                <span><strong>{msg.tool.name}</strong></span>
              </div>
            )}
            <div className="message-content">
              {msg.content === '...' && isExecuting ? (
                <div className="loading-state inline">
                  <div className="loader pulse"></div>
                  <span>THINKING...</span>
                </div>
              ) : msg.role === 'assistant' ? (
                <div className="markdown-body">
                  <ReactMarkdown>{msg.content}</ReactMarkdown>
                </div>
              ) : (
                <pre>{msg.content}</pre>
              )}
            </div>
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>

      <div className="intake-input-container glass-panel">
        <div className="intake-main-row">
          <textarea 
            placeholder="ENTER COMMAND OR PROMPT FOR SYSTEM..."
            value={prompt}
            onChange={e => setPrompt(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleExecute();
              }
            }}
            disabled={isExecuting}
            className="intake-textarea"
          />
          <div className="intake-actions-right">
            <select 
              className="boss-ai-select"
              value={bossAiOverride}
              onChange={e => setBossAiOverride(e.target.value)}
            >
              <option value="">AUTO (BOSS AI)</option>
              {tools.filter(t => t.status === 'connected').map(t => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            <div className="intake-actions-bottom-right">
              <button className="attach-file-btn" title="Attach File (UI Only)" onClick={() => {}}>
                <Plus size={18} />
              </button>
              <button 
                className={`execute-btn ${isExecuting ? 'loading' : ''}`} 
                onClick={handleExecute}
                disabled={isExecuting || !prompt.trim()}
              >
                {isExecuting ? <div className="loader"></div> : <><Send size={18} /> <span>SEND</span></>}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
