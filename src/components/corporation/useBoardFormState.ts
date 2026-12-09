import { useState } from "react";

export function useBoardFormState() {
  const [agendaForm, setAgendaForm] = useState({
    show: false,
    type: "dividend_change",
    title: "",
    desc: "",
    proposing: false,
    dividendRate: 5,
    submittingDividend: false,
  });
  const [resolutionForm, setResolutionForm] = useState({
    show: false,
    title: "",
    desc: "",
    category: "governance",
    binding: false,
    submitting: false,
  });
  const [observerForm, setObserverForm] = useState({
    name: "",
    shares: 0,
    submitting: false,
  });
  const [ceoCompForm, setCeoCompForm] = useState({
    salary: 5000,
    submitting: false,
  });
  const [defenseForm, setDefenseForm] = useState({
    poisonPill: false,
    goldenParachute: false,
    doCoverage: 100000,
    submittingInsurance: false,
  });

  const showPropose = agendaForm.show;
  const setShowPropose = (v: boolean) => setAgendaForm((f) => ({ ...f, show: v }));
  const agendaType = agendaForm.type;
  const setAgendaType = (v: string) => setAgendaForm((f) => ({ ...f, type: v }));
  const agendaTitle = agendaForm.title;
  const setAgendaTitle = (v: string) => setAgendaForm((f) => ({ ...f, title: v }));
  const agendaDesc = agendaForm.desc;
  const setAgendaDesc = (v: string) => setAgendaForm((f) => ({ ...f, desc: v }));
  const proposing = agendaForm.proposing;
  const setProposing = (v: boolean) => setAgendaForm((f) => ({ ...f, proposing: v }));
  const dividendRate = agendaForm.dividendRate;
  const setDividendRate = (v: number) => setAgendaForm((f) => ({ ...f, dividendRate: v }));
  const submittingDividend = agendaForm.submittingDividend;
  const setSubmittingDividend = (v: boolean) =>
    setAgendaForm((f) => ({ ...f, submittingDividend: v }));

  const showResolution = resolutionForm.show;
  const setShowResolution = (v: boolean) => setResolutionForm((f) => ({ ...f, show: v }));
  const resolutionTitle = resolutionForm.title;
  const setResolutionTitle = (v: string) => setResolutionForm((f) => ({ ...f, title: v }));
  const resolutionDesc = resolutionForm.desc;
  const setResolutionDesc = (v: string) => setResolutionForm((f) => ({ ...f, desc: v }));
  const resolutionCategory = resolutionForm.category;
  const setResolutionCategory = (v: string) => setResolutionForm((f) => ({ ...f, category: v }));
  const resolutionBinding = resolutionForm.binding;
  const setResolutionBinding = (v: boolean) => setResolutionForm((f) => ({ ...f, binding: v }));
  const submittingResolution = resolutionForm.submitting;
  const setSubmittingResolution = (v: boolean) =>
    setResolutionForm((f) => ({ ...f, submitting: v }));

  const observerName = observerForm.name;
  const setObserverName = (v: string) => setObserverForm((f) => ({ ...f, name: v }));
  const observerShares = observerForm.shares;
  const setObserverShares = (v: number) => setObserverForm((f) => ({ ...f, shares: v }));
  const submittingObserver = observerForm.submitting;
  const setSubmittingObserver = (v: boolean) => setObserverForm((f) => ({ ...f, submitting: v }));

  const ceoSalary = ceoCompForm.salary;
  const setCeoSalary = (v: number) => setCeoCompForm((f) => ({ ...f, salary: v }));
  const submittingCeoComp = ceoCompForm.submitting;
  const setSubmittingCeoComp = (v: boolean) => setCeoCompForm((f) => ({ ...f, submitting: v }));

  const poisonPillActive = defenseForm.poisonPill;
  const setPoisonPillActive = (v: boolean) => setDefenseForm((f) => ({ ...f, poisonPill: v }));
  const goldenParachute = defenseForm.goldenParachute;
  const setGoldenParachute = (v: boolean) => setDefenseForm((f) => ({ ...f, goldenParachute: v }));
  const doCoverage = defenseForm.doCoverage;
  const setDoCoverage = (v: number) => setDefenseForm((f) => ({ ...f, doCoverage: v }));
  const submittingInsurance = defenseForm.submittingInsurance;
  const setSubmittingInsurance = (v: boolean) =>
    setDefenseForm((f) => ({ ...f, submittingInsurance: v }));

  return {
    agendaForm,
    setAgendaForm,
    resolutionForm,
    setResolutionForm,
    observerForm,
    setObserverForm,
    ceoCompForm,
    setCeoCompForm,
    defenseForm,
    setDefenseForm,
    showPropose,
    setShowPropose,
    agendaType,
    setAgendaType,
    agendaTitle,
    setAgendaTitle,
    agendaDesc,
    setAgendaDesc,
    proposing,
    setProposing,
    dividendRate,
    setDividendRate,
    submittingDividend,
    setSubmittingDividend,
    showResolution,
    setShowResolution,
    resolutionTitle,
    setResolutionTitle,
    resolutionDesc,
    setResolutionDesc,
    resolutionCategory,
    setResolutionCategory,
    resolutionBinding,
    setResolutionBinding,
    submittingResolution,
    setSubmittingResolution,
    observerName,
    setObserverName,
    observerShares,
    setObserverShares,
    submittingObserver,
    setSubmittingObserver,
    ceoSalary,
    setCeoSalary,
    submittingCeoComp,
    setSubmittingCeoComp,
    poisonPillActive,
    setPoisonPillActive,
    goldenParachute,
    setGoldenParachute,
    doCoverage,
    setDoCoverage,
    submittingInsurance,
    setSubmittingInsurance,
  };
}
